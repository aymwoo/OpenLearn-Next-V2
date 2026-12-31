/**
 * 课中「学生离开课堂」聚合提示（Issue IL7FHS）。
 *
 * ## 为什么是聚合而不是逐条
 *
 * 一个 40 人的班一节课可能产生上百次失焦；逐条 toast / 逐条追加动态流会让教师
 * 什么都读不到。因此这里只消费服务端的**聚合快照**（`GET focus-summary` 与
 * `classroom:focus_changed` 推送的 payload 是同一份结构），每次整块替换：
 *
 * - 顶部只报「当前还有 N 人不在」与「本节课累计 M 人次」；
 * - 列表按「仍未返回 → 最近离开」排序，只展示前若干人，其余折叠为「还有 k 人」；
 * - 数字每 60s 兜底拉一次，避免推送丢失后一直显示旧值。
 *
 * 面板本身不采集、不写库，纯展示；开关由服务端 `collectionEnabled` 决定。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { EyeOff, UserX, CheckCircle2, Clock } from 'lucide-react';
import { onSocketInstance } from '../../../services/socket-service';
import {
  fetchFocusSummary,
  formatAwayDuration,
  type ClassroomFocusLessonSummary,
} from '../../../services/classroom-focus';

/** 折叠后最多展示的学生数（窄侧栏里超过这个数量就失去可读性）。 */
const MAX_VISIBLE_STUDENTS = 6;
/** 推送之外的兜底刷新间隔。 */
const FALLBACK_REFRESH_MS = 60_000;

export interface FocusAwayPanelProps {
  lessonId: string | null;
  lang: 'zh' | 'en';
}

function formatClock(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function FocusAwayPanel({ lessonId, lang }: FocusAwayPanelProps) {
  const zh = lang === 'zh';
  const [summary, setSummary] = useState<ClassroomFocusLessonSummary | null>(null);
  const lessonRef = useRef<string | null>(lessonId);
  useEffect(() => {
    lessonRef.current = lessonId;
  }, [lessonId]);

  const refresh = useCallback(() => {
    const target = lessonRef.current;
    if (!target) {
      setSummary(null);
      return;
    }
    void fetchFocusSummary(target).then((res) => {
      // 课节已切换时丢弃迟到的响应
      if (lessonRef.current !== target) return;
      setSummary(res.ok ? res.data : null);
    });
  }, []);

  useEffect(() => {
    setSummary(null);
    refresh();
  }, [lessonId, refresh]);

  useEffect(() => {
    const timer = window.setInterval(refresh, FALLBACK_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // 实时推送：服务端推的就是聚合快照，这里整块替换（不做本地累加）。
  useEffect(() => {
    let detach: (() => void) | null = null;
    const off = onSocketInstance((socket) => {
      detach?.();
      const handler = (payload: ClassroomFocusLessonSummary) => {
        if (!payload || !Array.isArray(payload.students)) return;
        if (payload.lessonId && payload.lessonId !== lessonRef.current) return;
        setSummary((prev) => ({
          ...(prev ?? payload),
          ...payload,
          totals: payload.totals ?? prev?.totals ?? ({} as ClassroomFocusLessonSummary['totals']),
        }));
      };
      socket.on('classroom:focus_changed', handler);
      detach = () => socket.off('classroom:focus_changed', handler);
    });
    return () => {
      off();
      detach?.();
    };
  }, []);

  if (!lessonId) return null;

  const totals = summary?.totals;
  const students = summary?.students ?? [];
  const pendingStudents = students.filter((item) => item.pendingReturn);
  const visible = students.slice(0, MAX_VISIBLE_STUDENTS);
  const hiddenCount = students.length - visible.length;

  return (
    <section
      className="rounded-xl border border-theme bg-surface p-3 flex flex-col gap-2"
      aria-label={zh ? '学生离开课堂记录' : 'Students who left the classroom'}
    >
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-black text-main">
          <EyeOff size={13} className="text-amber-500" aria-hidden="true" />
          <span>{zh ? '离开课堂' : 'Left the class'}</span>
        </div>
        <span
          className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
            (totals?.pendingReturnCount ?? 0) > 0
              ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
              : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          {zh
            ? `${totals?.pendingReturnCount ?? 0} 人未返回 / 累计 ${totals?.eventCount ?? 0} 次`
            : `${totals?.pendingReturnCount ?? 0} away / ${totals?.eventCount ?? 0} total`}
        </span>
      </header>

      {!summary ? (
        <p className="text-[11px] text-subtle">{zh ? '正在读取…' : 'Loading…'}</p>
      ) : !summary.collectionEnabled && students.length === 0 ? (
        <p className="text-[11px] text-subtle">
          {zh ? '本节课未处于授课中，暂不采集焦点事件。' : 'Not in class right now — focus events are not collected.'}
        </p>
      ) : students.length === 0 ? (
        <p className="text-[11px] text-subtle flex items-center gap-1">
          <CheckCircle2 size={12} className="text-emerald-500" aria-hidden="true" />
          {zh ? '暂无学生离开课堂。' : 'No student has left the class.'}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {visible.map((item) => (
            <li key={item.studentId} className="flex items-center justify-between gap-2 text-[11px] leading-tight">
              <span className="flex items-center gap-1 min-w-0">
                {item.pendingReturn ? (
                  <UserX size={12} className="text-amber-500 shrink-0" aria-hidden="true" />
                ) : (
                  <Clock size={12} className="text-slate-400 shrink-0" aria-hidden="true" />
                )}
                <span className="font-bold text-main truncate">{item.studentName || item.studentId}</span>
                <span className="text-subtle shrink-0">
                  {item.pendingReturn
                    ? zh
                      ? `${formatClock(item.lastLeftAt)} 离开 · 未返回`
                      : `left ${formatClock(item.lastLeftAt)} · not back`
                    : zh
                      ? `${formatClock(item.lastLeftAt)} · 已返回`
                      : `${formatClock(item.lastLeftAt)} · back`}
                </span>
              </span>
              <span className="text-muted font-semibold shrink-0 tabular-nums">
                {formatAwayDuration(item.awayMs, lang)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {hiddenCount > 0 && (
        <p className="text-[10px] text-subtle">
          {zh ? `另有 ${hiddenCount} 名学生有离开记录（见课后报告）` : `${hiddenCount} more in the post-class report`}
        </p>
      )}

      {pendingStudents.length > 0 && (
        <p className="text-[10px] text-amber-600 dark:text-amber-400">
          {zh
            ? '提示：离开未返回的学生可能只是切到了其他窗口，请结合课堂观察判断。'
            : 'Note: a student may simply have switched windows — combine with your own observation.'}
        </p>
      )}
    </section>
  );
}

export default FocusAwayPanel;
