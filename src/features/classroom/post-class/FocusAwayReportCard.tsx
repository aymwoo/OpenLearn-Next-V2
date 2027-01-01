/**
 * 课后报告 · 课堂专注度（离开浏览器）卡片（Issue IL7FHS）。
 *
 * 数据源与课中聚合面板是同一个接口（`focus-summary`），因此「课中看到的」与
 * 「课后报告的」不会出现两套口径。报告只呈现聚合事实：
 *
 * - 有离开记录的学生数、累计离开次数、累计离开时长、未返回次数；
 * - 逐生明细（次数 / 累计时长 / 最长一次 / 最近一次离开与是否返回）；
 * - 插件槽 `classroom.focus.report`：第三方插件可直接拿到 `summary` 做扩展展示，
 *   免去再回拉一次接口（props 与宿主同源）。
 *
 * 明确不做的：不给学生排名、不下「专注度分数」结论 —— 离开窗口不等于走神，
 * 打分只会制造误判（同一口径见课中面板的提示文案）。
 */
import React, { useEffect, useState } from 'react';
import { EyeOff, AlertTriangle } from 'lucide-react';
import { ExtensionPointRenderer } from '../../../plugin-host/extension-point-renderer';
import { AccessibleTableRegion } from '../../../components/AccessibleTableRegion';
import {
  fetchFocusSummary,
  formatAwayDuration,
  type ClassroomFocusLessonSummary,
} from '../../../services/classroom-focus';

export interface FocusAwayReportCardProps {
  lessonId: string | null;
  classId?: string | null;
  lang: 'zh' | 'en';
}

function formatClock(timestamp: number | null): string {
  if (!timestamp) return '—';
  try {
    return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '—';
  }
}

export function FocusAwayReportCard({ lessonId, classId = null, lang }: FocusAwayReportCardProps) {
  const zh = lang === 'zh';
  const [summary, setSummary] = useState<ClassroomFocusLessonSummary | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!lessonId) {
      setSummary(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void fetchFocusSummary(lessonId).then((res) => {
      if (cancelled) return;
      setSummary(res.ok ? res.data : null);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [lessonId]);

  if (!lessonId) return null;

  const totals = summary?.totals;
  const rows = summary?.students ?? [];
  const hasRecords = rows.length > 0;

  return (
    <section
      className="bg-surface border border-theme rounded-2xl p-4 shadow-sm flex flex-col gap-3"
      aria-labelledby="post-class-focus-heading"
    >
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <EyeOff size={17} aria-hidden="true" />
          </div>
          <div>
            <h2 id="post-class-focus-heading" className="text-sm font-black text-main">
              {zh ? '课堂专注度 · 离开浏览器记录' : 'Classroom focus · browser away records'}
            </h2>
            <p className="text-[11px] text-muted mt-0.5">
              {zh
                ? '仅在授课中采集学生切走 / 最小化 / 关闭页面的离开与返回时间，不含屏幕内容'
                : 'Collected only during teaching: when a student switches away, minimises or closes the page.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap text-[11px] font-bold">
          <span className="px-2 py-1 rounded-lg bg-surface-secondary border border-theme text-muted">
            {zh ? `有记录学生 ${totals?.studentCount ?? 0} 人` : `${totals?.studentCount ?? 0} students`}
          </span>
          <span className="px-2 py-1 rounded-lg bg-surface-secondary border border-theme text-muted">
            {zh ? `离开 ${totals?.eventCount ?? 0} 次` : `${totals?.eventCount ?? 0} leaves`}
          </span>
          <span className="px-2 py-1 rounded-lg bg-surface-secondary border border-theme text-muted">
            {zh
              ? `累计 ${formatAwayDuration(totals?.awayMs ?? 0, lang)}`
              : `total ${formatAwayDuration(totals?.awayMs ?? 0, lang)}`}
          </span>
          {(totals?.pendingReturnCount ?? 0) > 0 && (
            <span className="px-2 py-1 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 flex items-center gap-1">
              <AlertTriangle size={11} aria-hidden="true" />
              {zh ? `${totals?.pendingReturnCount} 次未返回` : `${totals?.pendingReturnCount} not returned`}
            </span>
          )}
        </div>
      </header>

      {loading && !summary ? (
        <p className="text-xs text-subtle">{zh ? '正在读取离开记录…' : 'Loading away records…'}</p>
      ) : !hasRecords ? (
        <p className="text-xs text-subtle">
          {summary && !summary.collectionEnabled
            ? zh
              ? '本节课堂未处于授课中，或未产生离开记录。'
              : 'This lesson was not in the teaching stage, or no away record was produced.'
            : zh
              ? '本节暂无学生离开浏览器的记录。'
              : 'No student left the browser during this lesson.'}
        </p>
      ) : (
        <AccessibleTableRegion labelledBy="post-class-focus-heading">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-subtle border-b border-theme">
                <th scope="col" className="py-1.5 pr-2 font-bold">
                  {zh ? '学生' : 'Student'}
                </th>
                <th scope="col" className="py-1.5 px-2 font-bold text-right">
                  {zh ? '离开次数' : 'Leaves'}
                </th>
                <th scope="col" className="py-1.5 px-2 font-bold text-right">
                  {zh ? '累计时长' : 'Total'}
                </th>
                <th scope="col" className="py-1.5 px-2 font-bold text-right">
                  {zh ? '最长一次' : 'Longest'}
                </th>
                <th scope="col" className="py-1.5 px-2 font-bold">
                  {zh ? '最近离开' : 'Last left'}
                </th>
                <th scope="col" className="py-1.5 pl-2 font-bold">
                  {zh ? '是否返回' : 'Returned'}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.studentId} className="border-b border-theme/60 last:border-0">
                  <th scope="row" className="py-1.5 pr-2 font-bold text-main truncate max-w-[180px] text-left">
                    {row.studentName || row.studentId}
                  </th>
                  <td className="py-1.5 px-2 text-right tabular-nums text-muted">{row.eventCount}</td>
                  <td className="py-1.5 px-2 text-right tabular-nums text-muted">
                    {formatAwayDuration(row.awayMs, lang)}
                  </td>
                  <td className="py-1.5 px-2 text-right tabular-nums text-muted">
                    {formatAwayDuration(row.longestAwayMs, lang)}
                  </td>
                  <td className="py-1.5 px-2 tabular-nums text-muted">{formatClock(row.lastLeftAt)}</td>
                  <td className="py-1.5 pl-2">
                    <span
                      className={
                        row.pendingReturn
                          ? 'text-amber-600 dark:text-amber-400 font-bold'
                          : 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      }
                    >
                      {row.pendingReturn ? (zh ? '未返回' : 'Not returned') : formatClock(row.lastReturnedAt)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </AccessibleTableRegion>
      )}

      <p className="text-[10px] text-subtle">
        {zh
          ? '说明：离开窗口不等于走神，本报告不据此给学生打分或排名。'
          : 'Note: leaving the window does not mean a student was distracted; no score or ranking is derived here.'}
      </p>

      {/* 第三方扩展：可直接使用 summary 做自定义呈现（导出、家校推送、图表等） */}
      <ExtensionPointRenderer slot="classroom.focus.report" slotProps={{ lessonId, classId, lang, summary }} />
    </section>
  );
}

export default FocusAwayReportCard;
