/**
 * 大屏展台 · 真实课堂指标组件组
 *
 * 这些区块展示的每个数字都必须来自 `/api/classroom/stage/:lessonId/data`
 * （即真实的课堂流程数据），**不允许**任何形式的占位/示意值：
 *  - 没有数据 → 显示「—」或明确的空态说明；
 *  - 不用「典型值」「示例」填充 —— 投影给全班看，编造的数字会误导所有人。
 */
import React from 'react';
import { Users, UserCheck, Activity, MousePointerClick, FileCheck2, Radio, ClipboardList } from 'lucide-react';
import type {
  StageActivityBlock,
  StageActivityRun,
  StageAttendance,
  StageCoursewareStats,
  StageFeedItem,
  StageLessonQuizView,
} from './useStageDisplayFeed';

/** 计数类：0 是有意义的真实值，只有「字段缺失」才显示 — */
function count(value: number | undefined | null): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '—';
}

function percent(numerator: number, denominator: number): string {
  if (!denominator || denominator <= 0) return '—';
  return `${Math.round((numerator / denominator) * 100)}%`;
}

export function StageAttendanceCard({ attendance, zh = true }: { attendance?: StageAttendance; zh?: boolean }) {
  const online = attendance?.onlineInClass ?? 0;
  const expected = attendance?.expected ?? 0;
  const attended = attendance?.attended ?? 0;
  const onlineRate = percent(online, expected);
  // 有名单才有资格谈出勤率；没有名单时给 — 而不是 0%（0% 会被误读成「没人来」）
  const showRate = expected > 0;

  return (
    <div className="bg-slate-900/90 rounded-3xl border border-slate-800 p-6 shadow-xl flex flex-col gap-4">
      <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2 text-white font-bold text-base">
          <Users size={18} className="text-blue-400" />
          <span>{zh ? '课堂出勤' : 'Attendance'}</span>
        </div>
        <span
          data-testid="stage-attendance-online"
          className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300"
        >
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          {zh ? '实时在线' : 'Online'} {count(online)}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-3 text-center">
        <div className="bg-slate-800/50 rounded-2xl border border-slate-700/50 py-3">
          <div className="text-2xl font-black font-mono text-white">{count(online)}</div>
          <div className="text-[11px] text-slate-400 mt-1">{zh ? '本班在线' : 'Online'}</div>
        </div>
        <div className="bg-slate-800/50 rounded-2xl border border-slate-700/50 py-3">
          <div className="text-2xl font-black font-mono text-white">{count(attended)}</div>
          <div className="text-[11px] text-slate-400 mt-1">{zh ? '已到课' : 'Attended'}</div>
        </div>
        <div className="bg-slate-800/50 rounded-2xl border border-slate-700/50 py-3">
          <div className="text-2xl font-black font-mono text-white">{count(expected)}</div>
          <div className="text-[11px] text-slate-400 mt-1">{zh ? '应到' : 'Expected'}</div>
        </div>
      </div>

      {showRate ? (
        <>
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{zh ? '实到率' : 'Attendance rate'}</span>
            <span className="font-mono font-bold text-white">{percent(attended, expected)}</span>
          </div>
          <div className="h-3 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-500 rounded-full transition-all duration-500"
              style={{ width: percent(attended, expected) }}
            />
          </div>
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{zh ? '当前在线率' : 'Live online rate'}</span>
            <span className="font-mono font-bold text-emerald-300">{onlineRate}</span>
          </div>
        </>
      ) : (
        <p className="text-[11px] text-slate-400 leading-relaxed">
          {zh
            ? '本课节未绑定班级名单，暂无应到/实到口径（避免用 0% 误导为「无人到课」）。'
            : 'No class roster bound to this lesson; expected/attended is unavailable.'}
        </p>
      )}
    </div>
  );
}

export function StageCoursewareCard({ stats, zh = true }: { stats?: StageCoursewareStats; zh?: boolean }) {
  const attempts = stats?.attempts ?? 0;
  const participants = stats?.participants ?? 0;
  const completed = stats?.completed ?? 0;
  const avg = stats?.avgCompletion ?? 0;
  const hasAny = attempts > 0;

  return (
    <div className="bg-slate-900/90 rounded-3xl border border-slate-800 p-6 shadow-xl flex flex-col gap-4">
      <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2 text-white font-bold text-base">
          <MousePointerClick size={18} className="text-amber-400" />
          <span>{zh ? '互动课件参与' : 'Courseware Activity'}</span>
        </div>
        {hasAny && (
          <span className="text-xs text-slate-400 font-mono">
            {attempts} {zh ? '次作答' : 'attempts'}
          </span>
        )}
      </div>

      {hasAny ? (
        <>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="bg-slate-800/50 rounded-2xl border border-slate-700/50 py-3">
              <div className="text-2xl font-black font-mono text-white">{count(participants)}</div>
              <div className="text-[11px] text-slate-400 mt-1">{zh ? '参与人数' : 'Students'}</div>
            </div>
            <div className="bg-slate-800/50 rounded-2xl border border-slate-700/50 py-3">
              <div className="text-2xl font-black font-mono text-white">{count(completed)}</div>
              <div className="text-[11px] text-slate-400 mt-1">{zh ? '已完成' : 'Completed'}</div>
            </div>
            <div className="bg-slate-800/50 rounded-2xl border border-slate-700/50 py-3">
              <div className="text-2xl font-black font-mono text-white">{count(avg)}%</div>
              <div className="text-[11px] text-slate-400 mt-1">{zh ? '平均完成度' : 'Avg done'}</div>
            </div>
          </div>
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{zh ? '完成率' : 'Completion rate'}</span>
            <span className="font-mono font-bold text-white">{percent(completed, attempts)}</span>
          </div>
          <div className="h-3 w-full bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-amber-500 rounded-full transition-all duration-500"
              style={{ width: percent(completed, attempts) }}
            />
          </div>
        </>
      ) : (
        <p className="text-[11px] text-slate-400 leading-relaxed flex items-center gap-2">
          <FileCheck2 size={14} className="shrink-0" />
          {zh
            ? '还没有学生打开互动课件。展示口径为平台累计（含往期课节），作答数据将在学生开始操作后实时出现。'
            : 'No courseware activity yet.'}
        </p>
      )}
    </div>
  );
}

const FEED_ICON: Record<string, string> = {
  quiz_answered: '✅',
  checkin: '🙋',
  achievement: '🏅',
  assignment_submitted: '📄',
  assignment_graded: '🖊️',
  progress: '📈',
  courseware_submitted: '🖥️',
  answer: '💡',
  success: '🎉',
  info: 'ℹ️',
};

export function StageFeedCard({ feed, zh = true }: { feed?: StageFeedItem[]; zh?: boolean }) {
  const items = feed ?? [];

  return (
    <div className="bg-slate-900/90 rounded-3xl border border-slate-800 p-6 shadow-xl flex flex-col gap-3">
      <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2 text-white font-bold text-base">
          <Activity size={18} className="text-blue-400" />
          <span>{zh ? '课堂动态' : 'Live Feed'}</span>
        </div>
        <span className="text-xs text-slate-400 font-mono">
          {items.length} {zh ? '条' : 'items'}
        </span>
      </div>

      {items.length > 0 ? (
        <ul className="flex flex-col gap-1.5 max-h-64 overflow-y-auto no-scrollbar">
          {items.map((f) => (
            <li
              key={f.id}
              className="flex items-start gap-2 text-xs text-slate-300 px-2 py-1.5 rounded-lg hover:bg-slate-800/50 transition-colors"
            >
              <span aria-hidden="true" className="shrink-0">
                {FEED_ICON[f.type] ?? '•'}
              </span>
              <span className="flex-1 leading-relaxed break-words">
                {f.actorName ? <span className="font-bold text-white">{f.actorName}</span> : null}
                <span className="ml-1">{f.message}</span>
              </span>
              {f.at > 0 && (
                <span className="shrink-0 font-mono text-[10px] text-slate-400">
                  {new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[11px] text-slate-400 leading-relaxed flex items-center gap-2">
          <Radio size={14} className="shrink-0" />
          {zh ? '课堂动态会在学生答题、签到、提交课件时实时出现在这里。' : 'Live events will appear here.'}
        </p>
      )}
    </div>
  );
}

export function StageExitTicketProgress({
  submitted,
  expected,
  zh = true,
}: {
  submitted?: number;
  expected?: number;
  zh?: boolean;
}) {
  const done = submitted ?? 0;
  const total = expected ?? 0;
  return (
    <div className="flex items-center justify-between text-xs text-slate-400">
      <span className="flex items-center gap-1.5">
        <UserCheck size={13} className="text-indigo-400" />
        {zh ? '结课通票已提交' : 'Exit tickets submitted'}
      </span>
      <span className="font-mono font-bold text-white">
        {count(done)}
        {total > 0 ? ` / ${count(total)}` : ''}
      </span>
    </div>
  );
}

/**
 * 课堂活动运行卡（Issue IL1C2T 阶段 2/3 · 通用块渲染）。
 *
 * 服务端只回 `blocks`（分布 / 计数 / 词云 / 精选 / 分数段 / 正确率），这里按块类型
 * 渲染 —— 大屏不认识具体活动类型，新活动只要产出同样的块就能直接上屏。
 * 个体原文永远不在这里出现；讨论/填表的精选内容也已在服务端去标识。
 */
function blockUnit(unit: string | undefined, zh: boolean): string {
  switch (unit) {
    case 'answers':
      return zh ? '份' : 'answers';
    case 'posts':
      return zh ? '帖' : 'posts';
    case 'replies':
      return zh ? '条回复' : 'replies';
    case 'participants':
      return zh ? '人' : 'people';
    default:
      return '';
  }
}

function StageBlockView({ block, zh }: { block: StageActivityBlock; zh: boolean }) {
  if (block.kind === 'distribution') {
    return (
      <div className="p-5 bg-slate-800/50 rounded-2xl border border-slate-700/50 flex flex-col gap-3">
        <span className="font-semibold text-slate-200 text-base leading-snug">
          {block.title}
          {block.multiple ? <span className="ml-2 text-[11px] text-slate-400">{zh ? '多选' : 'multi'}</span> : null}
        </span>
        <div className="flex flex-col gap-2">
          {block.options.map((option) => (
            <div key={option.label} className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span className="truncate">{option.label}</span>
                <span className="font-mono font-bold text-indigo-300 shrink-0">
                  {option.share}% ({option.count})
                </span>
              </div>
              <div className="h-3 w-full bg-slate-700/40 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-indigo-500 to-blue-500 transition-all duration-500 rounded-full"
                  style={{ width: `${option.share}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (block.kind === 'count') {
    return (
      <div className="p-5 bg-slate-800/50 rounded-2xl border border-slate-700/50 flex flex-col gap-1">
        <span className="font-semibold text-slate-200 text-base leading-snug">{block.title}</span>
        <span className="text-4xl font-black text-indigo-300 font-mono">
          {count(block.count)}
          <span className="text-sm text-slate-400 ml-2">{blockUnit(block.unit, zh)}</span>
        </span>
      </div>
    );
  }

  if (block.kind === 'words') {
    return (
      <div className="p-5 bg-slate-800/50 rounded-2xl border border-slate-700/50 flex flex-col gap-3 xl:col-span-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-200 text-base">{block.title}</span>
          <span className="text-[11px] text-slate-400">
            {zh ? `基于 ${block.sourceCount} 份内容` : `${block.sourceCount} entries`}
          </span>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
          {block.items.map((item) => (
            <span
              key={item.text}
              className="font-bold text-indigo-200/90"
              style={{ fontSize: `${Math.min(28, 13 + item.count * 2)}px` }}
              title={`${item.text} ×${item.count}`}
            >
              {item.text}
            </span>
          ))}
        </div>
        <p className="text-[11px] text-slate-500">{zh ? '已去标识，仅展示高频词。' : 'De-identified keywords only.'}</p>
      </div>
    );
  }

  if (block.kind === 'curated') {
    return (
      <div className="p-5 bg-slate-800/50 rounded-2xl border border-indigo-700/40 flex flex-col gap-3 xl:col-span-2">
        <span className="font-semibold text-slate-200 text-base">{block.title}</span>
        {block.items.length === 0 ? (
          <p className="text-xs text-slate-400">{zh ? '教师尚未精选内容上屏。' : 'Nothing curated yet.'}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {block.items.map((item) => (
              <blockquote
                key={item.id}
                className="border-l-4 border-indigo-500/60 pl-3 text-sm text-slate-100 leading-relaxed"
              >
                {item.text}
              </blockquote>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (block.kind === 'score') {
    return (
      <div className="p-5 bg-slate-800/50 rounded-2xl border border-slate-700/50 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-200 text-base">{block.title}</span>
          <span className="text-xs text-slate-400">
            {zh ? '平均' : 'avg'} <span className="font-mono font-bold text-indigo-300">{block.average ?? '—'}</span>
          </span>
        </div>
        <div className="grid grid-cols-5 gap-2 items-end h-24">
          {block.buckets.map((bucket) => {
            const maxCount = Math.max(1, ...block.buckets.map((item) => item.count));
            return (
              <div key={bucket.label} className="flex flex-col items-center gap-1 h-full justify-end">
                <span className="text-[11px] font-mono text-indigo-300">{bucket.count}</span>
                <div
                  className="w-full bg-gradient-to-t from-indigo-600 to-blue-400 rounded-t"
                  style={{ height: `${Math.max(4, (bucket.count / maxCount) * 100)}%` }}
                />
                <span className="text-[10px] text-slate-400 whitespace-nowrap">{bucket.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (block.kind === 'accuracy') {
    const rate = block.rate ?? 0;
    return (
      <div className="p-5 bg-slate-800/50 rounded-2xl border border-slate-700/50 flex flex-col gap-2">
        <span className="font-semibold text-slate-200 text-base leading-snug">{block.title}</span>
        <span className="text-3xl font-black text-indigo-300 font-mono">
          {block.rate == null ? '—' : `${rate}%`}
          <span className="text-xs text-slate-400 ml-2">
            {block.correct}/{block.answered}
          </span>
        </span>
        <div className="h-3 w-full bg-slate-700/40 rounded-full overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 rounded-full transition-all duration-500"
            style={{ width: `${rate}%` }}
          />
        </div>
      </div>
    );
  }

  return <p className="text-sm text-slate-400 xl:col-span-2">{block.text}</p>;
}

/** 阶段 1 的 `questions` 字段兼容：老快照没有 blocks 时按旧结构渲染。 */
function legacyBlocks(run: StageActivityRun): StageActivityBlock[] {
  const total = run.participants;
  return (run.questions || []).map((question) => {
    if (question.type === 'text') {
      return { kind: 'count', id: question.id, title: question.title, count: question.answered ?? 0, unit: 'answers' };
    }
    return {
      kind: 'distribution',
      id: question.id,
      title: question.title,
      multiple: question.type === 'multiple',
      options: (question.options || []).map((label) => {
        const value = question.distribution?.[label] ?? 0;
        return { label, count: value, share: total > 0 ? Math.round((value / total) * 100) : 0 };
      }),
    };
  });
}

export function StageActivityRunCard({ run, zh = true }: { run: StageActivityRun; zh?: boolean }) {
  const total = run.participants;
  const roster = run.totalStudents;
  const blocks = run.blocks && run.blocks.length > 0 ? run.blocks : legacyBlocks(run);

  return (
    <div
      data-testid="stage-activity-run-card"
      className="bg-slate-900/90 rounded-3xl border border-indigo-800/50 p-8 shadow-xl flex flex-col gap-6"
      data-revision={run.revision ?? 0}
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 pb-4">
        <div className="flex items-center gap-3">
          <span className="p-2.5 bg-indigo-500/10 text-indigo-300 rounded-xl border border-indigo-500/20">
            <ClipboardList size={24} />
          </span>
          <div>
            <span className="text-xs font-bold text-indigo-300 uppercase tracking-wide">
              {run.expired
                ? zh
                  ? '课堂活动 · 已结束'
                  : 'Classroom Activity · Ended'
                : zh
                  ? '课堂活动进行中'
                  : 'Classroom Activity'}
            </span>
            <h3 className="text-xl font-bold text-white">{run.activityTitle || run.activityId}</h3>
            {run.prompt ? <p className="text-xs text-slate-400 mt-1 max-w-2xl line-clamp-2">{run.prompt}</p> : null}
          </div>
        </div>
        <div className="text-right">
          <span className="text-3xl font-black text-indigo-300 font-mono">{count(total)}</span>
          <span className="text-xs text-slate-400 block">
            {roster ? `${zh ? '人参与 / 应到 ' : 'joined / roster '}${roster}` : zh ? '人参与' : 'joined'}
          </span>
        </div>
      </div>

      {blocks.length === 0 ? (
        <p className="text-sm text-slate-400">{zh ? '该活动还没有可展示的统计。' : 'No statistics yet.'}</p>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {blocks.map((block) => (
            <StageBlockView key={block.id} block={block} zh={zh} />
          ))}
        </div>
      )}
    </div>
  );
}

/** 白板随堂测实时正确率卡（Issue IL1C2T 阶段 3）。 */
export function StageLessonQuizCard({ quiz, zh = true }: { quiz: StageLessonQuizView; zh?: boolean }) {
  return (
    <div
      data-testid="stage-lesson-quiz-card"
      className="bg-slate-900/90 rounded-3xl border border-slate-800 p-8 shadow-xl flex flex-col gap-6"
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 pb-4">
        <div className="flex items-center gap-3">
          <span className="p-2.5 bg-emerald-500/10 text-emerald-300 rounded-xl border border-emerald-500/20">
            <FileCheck2 size={24} />
          </span>
          <div>
            <span className="text-xs font-bold text-emerald-300 uppercase tracking-wide">
              {zh ? '白板随堂测' : 'Whiteboard quiz'}
            </span>
            <h3 className="text-xl font-bold text-white">{quiz.activityTitle}</h3>
          </div>
        </div>
        <div className="text-right">
          <span className="text-3xl font-black text-emerald-300 font-mono">{count(quiz.participants)}</span>
          <span className="text-xs text-slate-400 block">{zh ? '人已作答' : 'answered'}</span>
        </div>
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {quiz.blocks.map((block) => (
          <StageBlockView key={block.id} block={block} zh={zh} />
        ))}
      </div>
    </div>
  );
}
