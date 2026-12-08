/**
 * 学案「活动级」导航 + 总览（Issue IL153V）。
 *
 * 与环节级导航（上一/下一环节）并列但语义不同：活动指针决定学生端**当前展示的活动**，
 * 一个环节可能承载多个同类型活动，所以要能停在同环节内的第 2、3 个活动上。
 *
 * 数据只读 `GET /api/lessons/:lessonId/activities?includeHidden=1`：授课教师能在总览里
 * 看到未发布的活动并禁用跳转（与 xuean 聚合接口的可见性同口径），学生端则永远只拿到可见项。
 */
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { LayoutList } from 'lucide-react';
import AccessibleDialog, {
  DialogBody,
  DialogCloseButton,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/AccessibleDialog';
import { getLessonActivities } from '../../../services/lessonActivitiesService';
import {
  groupActivitiesBySegment,
  isXueanActivityPublished,
  resolveActivityStepIndex,
  xueanActivityTypeLabel,
  type XueanActivityLike,
  type XueanActivitySegmentLike,
} from './xuean-activity-navigation';

export interface XueanActivityNavigationProps {
  lessonId: string;
  /** 当前活动指针（教师指定 / 学生跟随）；null 表示还没指定过。 */
  activeActivityId: string | null;
  /** 课节时间轴环节，用于总览按环节归类。 */
  segments: readonly XueanActivitySegmentLike[];
  lang?: 'zh' | 'en';
  /** 跳转到某个活动；宿主负责同步环节、落库并广播。 */
  onJump: (activity: { id: string; type?: string | null; segmentId?: string | null }) => void;
}

const NAV_BUTTON_CLASS =
  'px-2 py-1 rounded-md border border-theme/50 bg-surface text-xs font-medium text-main hover:bg-surface-secondary aria-disabled:opacity-40 aria-disabled:cursor-not-allowed disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';

export function XueanActivityNavigation({
  lessonId,
  activeActivityId,
  segments,
  lang = 'zh',
  onJump,
}: XueanActivityNavigationProps) {
  const zh = lang === 'zh';
  const [activities, setActivities] = useState<XueanActivityLike[] | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const titleId = useId();

  const refresh = useCallback(async () => {
    if (!lessonId) {
      setActivities([]);
      return;
    }
    let res = await getLessonActivities(lessonId, { includeHidden: true });
    if (!res.ok) {
      // 协同教师不是课节创建者时拿不到未发布项（服务端 403）：退回可见列表，
      // 导航仍然可用，只是看不到草稿活动。
      res = await getLessonActivities(lessonId);
    }
    if (res.ok && Array.isArray(res.data)) {
      setActivities(res.data as XueanActivityLike[]);
    }
  }, [lessonId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 总览每次打开都拉一次：备课面可能刚发布/新建过活动，不应停留在进课堂时的快照。
  useEffect(() => {
    if (overviewOpen) void refresh();
  }, [overviewOpen, refresh]);

  const all = useMemo(() => activities ?? [], [activities]);
  // 步进只在「已发布」序列里走：跳过未发布活动，学生端编号与教师端位置才对得上。
  const published = useMemo(() => all.filter((activity) => isXueanActivityPublished(activity)), [all]);
  const positionById = useMemo(
    () => new Map(published.map((activity, index) => [activity.id, index + 1])),
    [published],
  );
  const groups = useMemo(() => groupActivitiesBySegment(segments, all), [segments, all]);

  const currentIndex = published.findIndex((activity) => activity.id === activeActivityId);
  const currentActivity = currentIndex >= 0 ? published[currentIndex] : null;
  const prevIndex = resolveActivityStepIndex(published, activeActivityId, -1);
  const nextIndex = resolveActivityStepIndex(published, activeActivityId, 1);

  const jump = (activity: XueanActivityLike) => {
    // 显式归属的环节优先（与左栏归类同口径）；未指派时交给宿主按 type 推断。
    const segmentId = typeof activity.segment_id === 'string' && activity.segment_id ? activity.segment_id : undefined;
    onJump({ id: activity.id, type: activity.type ?? null, segmentId });
  };

  // 没有活动时整行不出现：空白导航条只会让人以为功能坏了。
  if (all.length === 0) return null;

  return (
    <div
      data-testid="xuean-activity-nav"
      className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-theme/60 bg-surface-secondary/40 px-2 py-1.5"
    >
      <span className="shrink-0 text-[11px] font-bold uppercase tracking-wide text-muted">
        {zh ? '活动' : 'Activity'}
      </span>
      <button
        type="button"
        data-testid="xuean-activity-prev"
        aria-disabled={prevIndex < 0}
        onClick={() => {
          const target = prevIndex >= 0 ? published[prevIndex] : null;
          if (target) jump(target);
        }}
        className={NAV_BUTTON_CLASS}
      >
        {zh ? '‹ 上一活动' : '‹ Previous'}
      </button>
      <span data-testid="xuean-activity-position" className="shrink-0 text-[11px] font-mono text-muted tabular-nums">
        {currentIndex >= 0 ? `${currentIndex + 1} / ${published.length}` : `— / ${published.length}`}
      </span>
      <button
        type="button"
        data-testid="xuean-activity-next"
        aria-disabled={nextIndex < 0}
        onClick={() => {
          const target = nextIndex >= 0 ? published[nextIndex] : null;
          if (target) jump(target);
        }}
        className={NAV_BUTTON_CLASS}
      >
        {zh ? '下一活动 ›' : 'Next ›'}
      </button>
      <span
        data-testid="xuean-activity-current"
        className="min-w-0 flex-1 truncate text-xs text-main"
        title={currentActivity?.title ?? undefined}
      >
        {currentActivity?.title ?? (zh ? '尚未指定活动' : 'No activity selected')}
      </span>
      <button
        type="button"
        data-testid="xuean-activity-overview"
        aria-haspopup="dialog"
        aria-expanded={overviewOpen}
        onClick={() => setOverviewOpen(true)}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-theme/50 bg-surface px-2 py-1 text-xs font-medium text-main hover:bg-surface-secondary"
      >
        <LayoutList size={12} aria-hidden="true" />
        {zh ? '总览' : 'Overview'}
      </button>

      <AccessibleDialog open={overviewOpen} onClose={() => setOverviewOpen(false)} ariaLabelledBy={titleId}>
        <DialogHeader>
          <DialogTitle
            id={titleId}
            description={
              zh ? '按环节归类；点任意活动即切到该活动并同步全班。' : 'Grouped by phase. Pick one to sync the class.'
            }
          >
            {zh ? '活动总览' : 'Activity overview'}
          </DialogTitle>
          <DialogCloseButton label={zh ? '关闭' : 'Close'} onClick={() => setOverviewOpen(false)} />
        </DialogHeader>
        <DialogBody className="max-h-[60vh] overflow-y-auto">
          <div className="space-y-3">
            {groups.map((group) => (
              <section key={group.segment?.id ?? group.title} aria-label={group.title}>
                <h3 className="mb-1.5 flex items-baseline gap-2 text-[11px] font-bold uppercase tracking-wide text-muted">
                  <span className="text-main">{group.title}</span>
                  <span className="font-mono tabular-nums">{group.activities.length}</span>
                </h3>
                <ul className="space-y-1">
                  {group.activities.map((activity) => {
                    const position = positionById.get(activity.id) ?? null;
                    const isCurrent = activity.id === activeActivityId;
                    const publishedNow = position !== null;
                    return (
                      <li key={activity.id}>
                        <button
                          type="button"
                          data-testid={`xuean-activity-jump-${activity.id}`}
                          disabled={!publishedNow}
                          aria-current={isCurrent ? 'true' : undefined}
                          title={
                            publishedNow
                              ? undefined
                              : zh
                                ? '尚未发布给学生，暂时不能跳转'
                                : 'Not published to students yet'
                          }
                          onClick={() => {
                            setOverviewOpen(false);
                            jump(activity);
                          }}
                          className={`flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                            isCurrent
                              ? 'border-primary-theme/40 bg-primary-theme/10 text-primary-theme'
                              : 'border-theme/60 bg-surface text-main hover:bg-surface-secondary'
                          } disabled:cursor-not-allowed disabled:border-dashed disabled:text-muted disabled:opacity-60`}
                        >
                          <span className="w-6 shrink-0 text-center font-mono text-[11px] tabular-nums">
                            {publishedNow ? position : '—'}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{activity.title || activity.id}</span>
                          <span className="shrink-0 rounded border border-theme/60 px-1 py-0.5 text-[10px] text-muted">
                            {xueanActivityTypeLabel(activity.type)}
                          </span>
                          {!publishedNow && (
                            <span className="shrink-0 rounded bg-amber-500/10 px-1 py-0.5 text-[10px] font-bold text-amber-600">
                              {zh ? '未发布' : 'Draft'}
                            </span>
                          )}
                          {isCurrent && (
                            <span className="shrink-0 rounded bg-primary-theme/15 px-1 py-0.5 text-[10px] font-bold text-primary-theme">
                              {zh ? '当前' : 'Current'}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </DialogBody>
        <DialogFooter>
          <button
            type="button"
            onClick={() => setOverviewOpen(false)}
            className="cursor-pointer rounded-lg border border-theme px-3 py-1.5 text-xs font-semibold text-muted hover:bg-surface-secondary hover:text-main"
          >
            {zh ? '关闭' : 'Close'}
          </button>
        </DialogFooter>
      </AccessibleDialog>
    </div>
  );
}
