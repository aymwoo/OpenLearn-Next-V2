import { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  ChevronsUpDown,
  Plus,
  ChevronLeft,
  ChevronDown,
  HelpCircle,
  FileText,
  SquarePlus,
  Radio,
  Presentation,
  LayoutGrid,
} from 'lucide-react';
import { ExtensionPointRenderer } from '../../plugin-host/extension-point-renderer';
import { useOptionalPluginHost } from '../../plugin-host/plugin-host-context';
import type { WhiteboardPageItem } from '../whiteboard/InteractiveWhiteboard';
import { isElementVisibleOnPage, isSharedPage } from '../whiteboard/utils/pagination-utils';
import { isModePacksEnabled } from './mode-pack/flags';
import { resolveOutlineContribution } from './mode-pack/outlineContribution';
import { useModePackCatalog } from './mode-pack/useModePackCatalog';
import { getLessonActivities } from '../../services/lessonActivitiesService.js';
import { OpenStateBulkControls, OpenStateSelect } from '../../components/OpenStateControls.js';
import {
  bulkOpenState,
  countOpenStates,
  EMPTY_OPEN_STATE,
  getOpenState,
  resetOpenState,
  setOpenState,
  stateOf,
  type LessonOpenState,
  type OpenStateEntry,
  type OpenStateValue,
} from '../../services/openStateService.js';
import { groupXueanActivities } from './xueanActivityGrouping';
import { isXueanActivityPublished } from './mode-pack/xuean-activity-navigation';
import type { StudentProgressType } from '../../types/app';

/** 学案活动大纲行（只取渲染所需字段，避免把 config_json 等重字段传进插件指针） */
type OutlineActivity = {
  id: string;
  title: string;
  type: string;
  /** Issue IL14JX：显式归属的环节 id；空则由归类逻辑按 type 推断。 */
  segment_id?: string | null;
  order_index?: number;
  required?: boolean | number;
  /** Issue IL15Q3：发布状态（接口 `SELECT *` 已返回），用于把不可进入的活动渲染成禁用行。 */
  visible?: number | boolean | null;
  release_at?: number | null;
};

/** 左栏点击活动行时交给宿主的跳转指令（IL15Q3）。 */
export interface ClassroomSelectedActivity {
  id: string;
  type?: string | null;
  /** 该行所在抽屉的环节 id；「未归属」区为 null，由宿主按类型兜底或只移动指针。 */
  segmentId?: string | null;
}

export interface TimelineSegmentItem {
  id: string;
  title: string;
  duration?: string;
  notes?: string;
  [key: string]: unknown;
}

export interface ClassroomTimelineSidebarProps {
  timelineSegments: TimelineSegmentItem[];
  activeSegmentId: string | null;
  whiteboardPages: WhiteboardPageItem[];
  currentWhiteboardPage: number;
  expandedSegmentMap: Record<string, boolean>;
  elements: Array<{ id?: string; type?: string; data: string }>;
  selectedLesson: string | null;
  /** 本课节逐生进度（教师视角）：用于给页行注入环节级完成度，学生端不传 */
  liveClassStudentProgress?: StudentProgressType[];
  lang: string;
  onToggleAllSegments: () => void;
  onToggleSegmentExpand: (segId: string) => void;
  onAddPage: () => void;
  onCollapse: () => void;
  onSelectPage: (globalIdx: number, segId?: string) => void;
  onStartSegment: (seg: TimelineSegmentItem) => void;
  /**
   * 学案活动跳转（IL15Q3）：点击左栏活动行即进入该活动并同步全班。
   * 缺省时活动行保持只读展示（学生端 / 预览场景不传）。
   */
  onSelectActivity?: (activity: ClassroomSelectedActivity) => void;
  /** 全班当前活动指针：命中的活动行高亮并标 `aria-current`。 */
  activeActivityId?: string | null;
  getPagesForSegment: (
    seg: TimelineSegmentItem,
    segIdx: number,
  ) => Array<{ page: WhiteboardPageItem; globalIdx: number }>;
}

/**
 * 清除 HTML 标签与实体，转换为紧凑纯文本（用于 tooltip / hover 提示）
 */
export function stripHtml(html?: string): string {
  if (!html) return '';
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** `student_lesson_progress.completed_segments` 是环节 id 的 JSON 数组串；脏数据一律按空处理。 */
export function parseCompletedSegments(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** 「未归属」兜底区在界面最上方，和各环节共用同一条连续编号序列。 */
const UNASSIGNED_SEGMENT_KEY = '__unassigned__';

/** 学案活动行：环节抽屉与「未归属」兜底区共用，避免两处渲染漂移。 */
function OutlineActivityRows({
  activities,
  segment,
  lessonId,
  lang,
  numberOffset,
  openState,
  onOpenStateChange,
  activeActivityId,
  onSelectActivity,
}: {
  activities: OutlineActivity[];
  segment: TimelineSegmentItem;
  lessonId: string | null;
  lang: string;
  /** 本区之前已展示的活动数，用于全课节连续编号（Issue IL15OT）。 */
  numberOffset: number;
  openState: LessonOpenState;
  onOpenStateChange: (activityId: string, state: OpenStateValue) => void;
  activeActivityId?: string | null;
  onSelectActivity?: (activity: ClassroomSelectedActivity) => void;
}) {
  const zh = lang === 'zh';
  const ownerSegmentId = segment.id === UNASSIGNED_SEGMENT_KEY ? null : segment.id;

  return (
    <div className="flex flex-col gap-1">
      {activities.map((activity, activityIndex) => {
        const number = numberOffset + activityIndex + 1;
        const title = activity.title || `${zh ? '活动' : 'Activity'} ${number}`;
        // 与服务端广播同口径：visible=1 且 release_at 已到才可进入；否则禁用并说明原因，
        // 避免「点了没反应」（IL15Q3）。
        const published = isXueanActivityPublished(activity);
        const isCurrent = !!activeActivityId && activity.id === activeActivityId;
        const canJump = published && !!onSelectActivity;

        const go = () => {
          if (!canJump) return;
          onSelectActivity?.({ id: activity.id, type: activity.type ?? null, segmentId: ownerSegmentId });
        };
        const disabledTitle = !published
          ? zh
            ? '尚未发布给学生，暂不能进入'
            : 'Not published to students yet'
          : undefined;

        return (
          <div
            key={activity.id}
            data-testid="outline-xuean-activity-row"
            data-activity-id={activity.id}
            data-activity-segment-id={ownerSegmentId ?? ''}
            data-published={published ? 'true' : 'false'}
            title={disabledTitle}
            onClick={go}
            className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg text-xs border transition-colors ${
              canJump ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
            } ${
              isCurrent
                ? 'bg-primary-theme/10 border-primary-theme/50 ring-1 ring-primary-theme/25'
                : published
                  ? 'bg-surface border-theme/40 hover:border-primary-theme/40'
                  : 'bg-surface border-dashed border-theme/50'
            }`}
          >
            {/* 整行可点，但真正的可聚焦控件是行内这个按钮：Enter / Space 由浏览器原生处理，
                扩展槽里的插件按钮不会被 role="button" 行吞掉键盘事件。 */}
            <button
              type="button"
              data-testid="outline-xuean-activity-jump"
              disabled={!canJump}
              aria-current={isCurrent ? 'true' : undefined}
              title={disabledTitle ?? (zh ? `进入「${title}」并同步全班` : `Enter "${title}" and sync the class`)}
              onClick={(e) => {
                // 阻止冒泡到整行，避免同一次点击触发两遍跳转
                e.stopPropagation();
                go();
              }}
              className={`flex min-w-0 flex-1 items-center gap-1.5 bg-transparent text-left text-xs text-inherit ${
                canJump ? 'cursor-pointer' : 'cursor-not-allowed'
              }`}
            >
              <span className="text-[10px] px-1.5 py-0.2 rounded font-mono font-bold bg-surface-secondary text-muted shrink-0">
                A{number}
              </span>
              <span className="truncate tracking-tight font-medium">{title}</span>
              <span className="text-[10px] px-1 py-0.2 rounded border border-theme/50 text-muted shrink-0">
                {activity.type}
              </span>
              {!published && (
                <span className="text-[10px] px-1 py-0.2 rounded bg-amber-500/10 text-amber-600 font-bold shrink-0">
                  {zh ? '未发布' : 'Draft'}
                </span>
              )}
              {isCurrent && (
                <span className="text-[10px] px-1 py-0.2 rounded bg-primary-theme/15 text-primary-theme font-bold shrink-0">
                  {zh ? '当前' : 'Current'}
                </span>
              )}
            </button>
            {/* 活动行级操作槽：开放状态开关（Issue IL160Z）+ 重新派发 / 跳转批阅 / 附加资源等；点击不触发整行跳转 */}
            <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
              <OpenStateSelect
                lang={lang}
                value={stateOf(openState, 'activity', activity.id)}
                onChange={(state) => onOpenStateChange(activity.id, state)}
                label={lang === 'zh' ? `活动「${activity.title}」开放状态` : `Open state of ${activity.title}`}
              />
              <ExtensionPointRenderer
                slot="classroom.outline.activity_action"
                slotProps={{ activity, activityIndex, segment, lessonId, lang }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ClassroomTimelineSidebar({
  timelineSegments,
  activeSegmentId,
  whiteboardPages,
  currentWhiteboardPage,
  expandedSegmentMap,
  elements,
  selectedLesson,
  liveClassStudentProgress,
  lang,
  onToggleAllSegments,
  onToggleSegmentExpand,
  onAddPage,
  onCollapse,
  onSelectPage,
  onStartSegment,
  onSelectActivity,
  activeActivityId,
  getPagesForSegment,
}: ClassroomTimelineSidebarProps) {
  const modePacks = useModePackCatalog();
  const pluginHost = useOptionalPluginHost();

  // Issue IL160Z：环节与学案活动开关都在课堂侧边栏内管理，服务端为真值。
  // 放在这里而不是备课面板，是为了让学案模式课堂上课时也能即时开关活动。
  const [openState, setOpenStateValue] = useState<LessonOpenState>(EMPTY_OPEN_STATE);
  useEffect(() => {
    if (!selectedLesson) {
      setOpenStateValue(EMPTY_OPEN_STATE);
      return;
    }
    let cancelled = false;
    void getOpenState(selectedLesson).then((result) => {
      if (!cancelled && result.ok) setOpenStateValue(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedLesson]);

  const applyOpenState = (
    result: { ok: true; data: { openState: LessonOpenState } } | { ok: false; error: unknown },
  ) => {
    if (result.ok) setOpenStateValue(result.data.openState);
  };

  const changeOpenState = (kind: 'segment' | 'activity', id: string, state: OpenStateValue) => {
    if (!selectedLesson) return;
    void setOpenState(selectedLesson, { kind, id, state }).then(applyOpenState);
  };

  const bulkChangeOpenState = (action: 'openAll' | 'closeAll' | 'reset') => {
    if (!selectedLesson) return;
    if (action === 'reset') {
      void resetOpenState(selectedLesson).then(applyOpenState);
      return;
    }
    const value: OpenStateValue = action === 'openAll' ? 'open' : 'closed';
    const entries: OpenStateEntry[] = [
      ...timelineSegments.map((segment) => ({ kind: 'segment' as const, id: segment.id, state: value })),
      ...outlineActivities.map((activity) => ({ kind: 'activity' as const, id: activity.id, state: value })),
    ];
    void bulkOpenState(selectedLesson, entries).then(applyOpenState);
  };

  // 学案活动大纲：一次拉取课时级活动，再按 segment_id / type 规则归类到各环节。
  // 未指派且无法推断的活动进「未归属」兜底区，不丢失、不重复。
  const [outlineActivities, setOutlineActivities] = useState<OutlineActivity[]>([]);
  const [activitiesLoading, setActivitiesLoading] = useState(false);
  const [activitiesError, setActivitiesError] = useState(false);

  const needsOutlineActivities = useMemo(
    () =>
      timelineSegments.some((seg) => {
        const open = expandedSegmentMap[seg.id] ?? seg.id === activeSegmentId;
        if (!open) return false;
        const outline = isModePacksEnabled()
          ? resolveOutlineContribution({
              segmentType: typeof seg.type === 'string' ? seg.type : null,
              packs: modePacks.length > 0 ? modePacks : undefined,
            })
          : { kind: 'whiteboard-pages' as const };
        return outline.kind === 'xuean-activities';
      }),
    [timelineSegments, expandedSegmentMap, activeSegmentId, modePacks],
  );

  useEffect(() => {
    if (!selectedLesson || !needsOutlineActivities) return;
    let cancelled = false;
    setActivitiesLoading(true);
    setActivitiesError(false);
    // 教师端按 `includeHidden=1` 拉活动：未发布的活动也要出现在大纲里（渲染成禁用行），
    // 否则老师会以为活动「消失了」。协同教师不是课节创建者时服务端 403，退回可见列表。
    void (async () => {
      let res = await getLessonActivities(selectedLesson, { includeHidden: true });
      if (!res.ok) res = await getLessonActivities(selectedLesson);
      if (cancelled) return;
      if (res.ok && Array.isArray(res.data)) {
        setOutlineActivities(res.data as OutlineActivity[]);
      } else {
        setOutlineActivities([]);
        setActivitiesError(true);
      }
      setActivitiesLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedLesson, needsOutlineActivities]);

  // 环节归类：显式 segment_id 优先，未指派按 type 推断；未命中的活动单独兜底展示。
  const groupedActivities = useMemo(
    () => groupXueanActivities(outlineActivities, timelineSegments),
    [outlineActivities, timelineSegments],
  );

  // Issue IL15OT：序号按界面自上而下的展示顺序连续编号 —— 未归属区在最上方先编号，
  // 随后按 timelineSegments 顺序逐环节递增，不再在每个环节内从 A1 重新计数。
  const activityNumberOffsets = useMemo(() => {
    const offsets = new Map<string, number>();
    let cursor = 0;
    offsets.set(UNASSIGNED_SEGMENT_KEY, cursor);
    cursor += groupedActivities.unassigned.length;
    for (const seg of timelineSegments) {
      offsets.set(seg.id, cursor);
      cursor += groupedActivities.bySegmentId.get(seg.id)?.length ?? 0;
    }
    return offsets;
  }, [groupedActivities, timelineSegments]);

  // 环节级班级完成度：`completed_segments` 是各学生的已完成环节 id 数组（JSON 串）。
  // 页行只关心自己所在环节的完成比例，先按环节汇总一次，避免逐页重复解析。
  const segmentCompletion = useMemo(() => {
    const totals = new Map<string, { completed: number; total: number }>();
    for (const seg of timelineSegments) totals.set(seg.id, { completed: 0, total: 0 });
    for (const row of liveClassStudentProgress ?? []) {
      const done = parseCompletedSegments(row.completed_segments);
      for (const seg of timelineSegments) {
        const entry = totals.get(seg.id);
        if (!entry) continue;
        entry.total += 1;
        if (done.includes(seg.id)) entry.completed += 1;
      }
    }
    const result = new Map<string, { completed: number; total: number; percent: number }>();
    for (const [segId, entry] of totals) {
      result.set(segId, {
        ...entry,
        percent: entry.total > 0 ? Math.round((entry.completed / entry.total) * 100) : 0,
      });
    }
    return result;
  }, [timelineSegments, liveClassStudentProgress]);

  return (
    <div className="w-[280px] shrink-0 bg-surface border-r border-theme flex flex-col min-h-0 select-none shadow-xs">
      {/* 顶栏控制：标题/统计一行，快捷操作另起一行（IL19AV：窄侧栏中按钮组挤压标题） */}
      <div
        className="p-2.5 border-b border-theme/60 flex flex-col shrink-0 bg-surface-secondary/25 gap-2"
        data-testid="timeline-header"
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-primary-theme/10 text-primary-ink flex items-center justify-center shrink-0">
            <Clock size={13} />
          </div>
          {/* IL19AT：显式纵向排列 + 固定行距，避免标题与统计信息零间距紧贴（视觉重叠） */}
          <div className="min-w-0 flex flex-col gap-0.5" data-testid="timeline-heading-group">
            <h3
              className="text-xs font-black text-main tracking-tight whitespace-nowrap"
              data-testid="timeline-heading-title"
            >
              {lang === 'zh' ? '教学环节进度表' : 'Timeline Segments'}
            </h3>
            <div
              className="text-[11px] text-muted flex items-center gap-1.5 font-medium whitespace-nowrap"
              data-testid="timeline-heading-stats"
            >
              <span>
                {timelineSegments.length} {lang === 'zh' ? '环节' : 'steps'}
              </span>
              <span>•</span>
              <span>
                {whiteboardPages.length || 1} {lang === 'zh' ? '页面' : 'pages'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-0.5 flex-wrap">
          <OpenStateBulkControls
            lang={lang}
            counts={(() => {
              const seg = countOpenStates(
                openState,
                'segment',
                timelineSegments.map((s) => s.id),
              );
              const act = countOpenStates(
                openState,
                'activity',
                outlineActivities.map((a) => a.id),
              );
              return { follow: seg.follow + act.follow, open: seg.open + act.open, closed: seg.closed + act.closed };
            })()}
            onOpenAll={() => bulkChangeOpenState('openAll')}
            onCloseAll={() => bulkChangeOpenState('closeAll')}
            onReset={() => bulkChangeOpenState('reset')}
          />
          <button
            type="button"
            onClick={onToggleAllSegments}
            className="p-1 rounded-md text-muted hover:text-main hover:bg-surface border border-theme/40 transition-colors cursor-pointer"
            title={lang === 'zh' ? '全部展开/折叠抽屉' : 'Expand/Collapse All Drawers'}
          >
            <ChevronsUpDown size={13} />
          </button>
          <button
            type="button"
            onClick={onAddPage}
            className="p-1 rounded-md text-muted hover:text-primary-ink hover:bg-surface border border-theme/40 transition-colors cursor-pointer"
            title={lang === 'zh' ? '新建白板页面' : 'Add Whiteboard Page'}
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            className="p-1 rounded-md text-muted hover:text-main hover:bg-surface border border-theme/40 transition-colors cursor-pointer"
            title={lang === 'zh' ? '收起边栏以扩大白板视野' : 'Collapse Sidebar'}
          >
            <ChevronLeft size={13} />
          </button>
        </div>
      </div>

      {/* 滚动容器：教学环节抽屉列表 */}
      <div className="flex-1 overflow-y-auto min-h-0 p-2.5 flex flex-col gap-2 scrollbar-thin">
        {selectedLesson ? (
          <div className="space-y-2">
            {/* 未归属活动兜底：既没有显式指派，也无法按 type 推断到任何环节 */}
            {needsOutlineActivities && groupedActivities.unassigned.length > 0 && (
              <div
                data-testid="xuean-unassigned-activities"
                className="rounded-xl border border-dashed border-amber-500/40 bg-amber-500/5 px-2.5 py-2 flex flex-col gap-1"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-amber-700">
                  <span>{lang === 'zh' ? '未归属学案活动' : 'Unassigned Activities'}</span>
                  <span className="text-[10px] font-medium">{groupedActivities.unassigned.length}</span>
                </div>
                <p className="text-[10px] text-muted">
                  {lang === 'zh'
                    ? '未指派环节且无法按类型推断，仍对学生可见。可在备课中指定归属环节。'
                    : 'Not assigned to a segment; still visible to students.'}
                </p>
                <OutlineActivityRows
                  activities={groupedActivities.unassigned}
                  segment={{
                    id: UNASSIGNED_SEGMENT_KEY,
                    title: lang === 'zh' ? '未归属' : 'Unassigned',
                  }}
                  lessonId={selectedLesson}
                  lang={lang}
                  numberOffset={activityNumberOffsets.get(UNASSIGNED_SEGMENT_KEY) ?? 0}
                  openState={openState}
                  onOpenStateChange={(id, state) => changeOpenState('activity', id, state)}
                  activeActivityId={activeActivityId}
                  onSelectActivity={onSelectActivity}
                />
              </div>
            )}
            {timelineSegments.map((seg, idx) => {
              const isActive = activeSegmentId === seg.id;
              const isOpen = expandedSegmentMap[seg.id] ?? seg.id === activeSegmentId;
              const segPages = getPagesForSegment(seg, idx);
              const cleanNotes = stripHtml(seg.notes);
              const segProgress = segmentCompletion.get(seg.id) ?? null;

              return (
                <div
                  key={seg.id}
                  className={`rounded-xl border transition-all overflow-hidden ${
                    isActive
                      ? 'bg-surface border-primary-theme shadow-xs ring-1 ring-primary-theme/25'
                      : 'bg-surface border-theme/60 hover:border-primary-theme/40'
                  }`}
                >
                  {/* 抽屉头部 Header：两行式排版 */}
                  <div
                    onClick={() => onToggleSegmentExpand(seg.id)}
                    className={`p-2 transition-all cursor-pointer flex flex-col gap-1.5 select-none ${
                      isActive
                        ? 'bg-primary-theme/10 text-primary-ink'
                        : 'bg-surface hover:bg-surface-secondary/60 text-main'
                    }`}
                  >
                    {/* 第一行：折叠箭头 + 序号 + 环节标题 + Hover Notes 提示 */}
                    <div className="flex items-center gap-1.5 min-w-0 w-full">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleSegmentExpand(seg.id);
                        }}
                        className="p-0.5 rounded text-muted hover:text-main transition-transform cursor-pointer shrink-0"
                        title={
                          isOpen ? (lang === 'zh' ? '折叠抽屉' : 'Collapse') : lang === 'zh' ? '展开抽屉' : 'Expand'
                        }
                      >
                        <ChevronDown
                          size={12}
                          className={`transition-transform duration-200 ${isOpen ? '' : '-rotate-90'}`}
                        />
                      </button>
                      <span
                        className={`w-4 h-4 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${
                          isActive
                            ? 'bg-primary-solid text-white'
                            : 'bg-surface-secondary text-muted border border-theme/50'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <span
                        className={`text-xs font-bold truncate flex-1 min-w-0 ${
                          isActive ? 'text-primary-ink' : 'text-main'
                        }`}
                        title={cleanNotes ? `${seg.title}\n${cleanNotes}` : seg.title}
                      >
                        {seg.title}
                      </span>
                      {cleanNotes && (
                        <span
                          className="text-muted/70 hover:text-primary-ink cursor-help p-0.5 rounded shrink-0 transition-colors"
                          title={cleanNotes}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <HelpCircle size={12} />
                        </span>
                      )}
                    </div>

                    {/* 第二行：时间、页面数、加页、演示中/广播 */}
                    <div className="flex items-center justify-between gap-1.5 pl-5.5 pr-0.5 text-[11px] flex-nowrap whitespace-nowrap overflow-hidden">
                      <div className="flex items-center gap-2 min-w-0 flex-nowrap shrink-0">
                        {/* 时长 iconfont */}
                        <span
                          className="inline-flex items-center gap-0.5 font-mono text-[10px] text-muted shrink-0"
                          title={lang === 'zh' ? `预计时长: ${seg.duration}` : `Duration: ${seg.duration}`}
                        >
                          <Clock size={11} className="shrink-0 text-muted/70" />
                          <span>{seg.duration}</span>
                        </span>

                        {/* 页数 iconfont */}
                        <span
                          className="inline-flex items-center gap-0.5 font-mono text-[10px] text-primary-ink font-semibold shrink-0"
                          title={
                            lang === 'zh' ? `本环节关联 ${segPages.length} 个白板页面` : `${segPages.length} pages`
                          }
                        >
                          <FileText size={11} className="shrink-0 text-primary-ink/70" />
                          <span>{segPages.length}</span>
                        </span>

                        {/* 加页 iconfont 按钮 */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAddPage();
                          }}
                          className="p-0.5 rounded text-muted hover:text-primary-ink hover:bg-primary-theme/10 border border-theme/60 transition-colors flex items-center justify-center cursor-pointer shrink-0"
                          title={lang === 'zh' ? '在此环节加页' : 'Add page to segment'}
                        >
                          <SquarePlus size={12} className="shrink-0" />
                        </button>
                      </div>

                      <div className="flex items-center shrink-0">
                        <OpenStateSelect
                          lang={lang}
                          value={stateOf(openState, 'segment', seg.id)}
                          onChange={(state) => changeOpenState('segment', seg.id, state)}
                          label={lang === 'zh' ? `环节「${seg.title}」开放状态` : `Open state of ${seg.title}`}
                        />
                        {isActive ? (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full bg-emerald-600 text-white font-bold text-[10px] shrink-0 shadow-2xs"
                            title={lang === 'zh' ? '当前环节正在同步演示中' : 'Live Syncing'}
                          >
                            <Radio size={10} className="shrink-0 text-white" />
                            <span>{lang === 'zh' ? '演示中' : 'Live'}</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onStartSegment(seg);
                            }}
                            className="px-1.5 py-0.2 rounded text-[10px] font-medium text-muted hover:text-primary-ink hover:bg-primary-theme/10 border border-theme/40 transition-colors flex items-center gap-0.5 cursor-pointer shrink-0"
                            title={lang === 'zh' ? '广播此环节' : 'Broadcast Step'}
                          >
                            <Presentation size={11} />
                            <span>{lang === 'zh' ? '广播' : 'Start'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 抽屉展开内容 Body：Mode Pack 大纲贡献（白板页 / 学案活动）与插件动作扩展 */}
                  {isOpen && (
                    <div className="px-2 pb-2 pt-1 border-t border-theme/40 flex flex-col gap-1.5 bg-surface-secondary/20">
                      {(() => {
                        const outline = isModePacksEnabled()
                          ? resolveOutlineContribution({
                              segmentType: typeof seg.type === 'string' ? seg.type : null,
                              packs: modePacks.length > 0 ? modePacks : undefined,
                            })
                          : { kind: 'whiteboard-pages' as const, outlineContributionId: 'outline-whiteboard-pages' };
                        if (outline.kind === 'extension') {
                          const outlineExtensions = pluginHost?.getExtensions('classroom.outline' as never) ?? [];
                          const hasExtension = outlineExtensions.some((ext) => {
                            const cfg = (ext as { slotProps?: Record<string, unknown> }).slotProps ?? {};
                            const declared = cfg.outlineContributionId;
                            return (
                              typeof declared !== 'string' || !declared || declared === outline.outlineContributionId
                            );
                          });
                          if (hasExtension) {
                            return (
                              <div
                                data-testid="mode-pack-outline-extension"
                                data-outline-id={outline.outlineContributionId}
                                className="flex flex-col gap-1"
                              >
                                <ExtensionPointRenderer
                                  slot="classroom.outline"
                                  slotProps={{
                                    packId: outline.packId,
                                    outlineContributionId: outline.outlineContributionId,
                                    segment: seg,
                                    lessonId: selectedLesson,
                                    lang,
                                  }}
                                />
                              </div>
                            );
                          }
                          // 没有任何贡献时回退白板页面大纲（阶段 8 决策）。
                        }
                        if (outline.kind === 'xuean-activities') {
                          const segmentActivities = groupedActivities.bySegmentId.get(seg.id) ?? [];
                          return (
                            <div
                              data-testid="mode-pack-outline-xuean"
                              data-outline-id={outline.outlineContributionId}
                              data-segment-id={seg.id}
                              className="flex flex-col gap-1"
                            >
                              <div className="flex items-center justify-between text-[11px] text-muted px-0.5 font-bold">
                                <span>{lang === 'zh' ? '学案活动大纲' : 'Xuean Activities'}</span>
                                <span className="text-[10px] font-medium text-muted/80">
                                  {lang === 'zh' ? '本环节活动' : 'This segment'}
                                </span>
                              </div>
                              {activitiesLoading ? (
                                <div className="text-[11px] text-muted italic px-2 py-1.5 text-center">
                                  {lang === 'zh' ? '加载活动…' : 'Loading activities…'}
                                </div>
                              ) : activitiesError ? (
                                <div className="text-[11px] text-rose-600 px-2 py-1.5 text-center bg-rose-500/5 rounded-lg border border-dashed border-rose-500/30">
                                  {lang === 'zh' ? '活动加载失败' : 'Failed to load activities'}
                                </div>
                              ) : segmentActivities.length > 0 ? (
                                <OutlineActivityRows
                                  activities={segmentActivities}
                                  segment={seg}
                                  lessonId={selectedLesson}
                                  lang={lang}
                                  numberOffset={activityNumberOffsets.get(seg.id) ?? 0}
                                  openState={openState}
                                  onOpenStateChange={(id, state) => changeOpenState('activity', id, state)}
                                  activeActivityId={activeActivityId}
                                  onSelectActivity={onSelectActivity}
                                />
                              ) : (
                                <div className="text-[11px] text-muted italic px-2 py-1.5 text-center bg-surface/50 rounded-lg border border-dashed border-theme/50">
                                  {lang === 'zh' ? '本环节暂无学案活动' : 'No activities in this segment'}
                                </div>
                              )}
                              {/* 内置学案大纲也接受插件贡献（追加，不替换内置内容） */}
                              <ExtensionPointRenderer
                                slot="classroom.outline"
                                slotProps={{
                                  packId: 'xuean',
                                  outlineContributionId: outline.outlineContributionId,
                                  segment: seg,
                                  lessonId: selectedLesson,
                                  lang,
                                }}
                              />
                            </div>
                          );
                        }
                        return (
                          <div
                            data-testid="mode-pack-outline-whiteboard"
                            data-outline-id={outline.outlineContributionId}
                            className="flex flex-col gap-1"
                          >
                            <div className="flex items-center justify-between text-[11px] text-muted px-0.5 font-bold">
                              <span>{lang === 'zh' ? '白板页面大纲' : 'Whiteboard Outline'}</span>
                              <button
                                type="button"
                                onClick={onAddPage}
                                className="text-primary-ink hover:underline font-bold flex items-center gap-0.5 cursor-pointer text-[10px]"
                                title={lang === 'zh' ? '在此环节新建页面' : 'Add page to segment'}
                              >
                                <Plus size={10} />
                                <span>{lang === 'zh' ? '加页' : 'Add Page'}</span>
                              </button>
                            </div>

                            {segPages.length > 0 ? (
                              segPages.map(({ page: p, globalIdx }) => {
                                // 共享页会出现在每个环节的大纲里，但「当前」只能落在
                                // 正在演示的环节上，否则所有环节会同时被标成当前。
                                const isPageActive = isActive && globalIdx === currentWhiteboardPage;
                                const pageElementsCount = elements.filter(
                                  (el) =>
                                    el.type &&
                                    isElementVisibleOnPage(
                                      { id: el.id ?? '', type: el.type, data: el.data },
                                      p,
                                      globalIdx,
                                      seg.id,
                                    ),
                                ).length;

                                return (
                                  <div
                                    key={p.id || globalIdx}
                                    onClick={() => onSelectPage(globalIdx, seg.id)}
                                    className={`flex items-center justify-between px-2 py-1.5 rounded-lg text-xs transition-all cursor-pointer ${
                                      isPageActive
                                        ? 'bg-primary-solid text-white font-semibold shadow-2xs'
                                        : 'bg-surface hover:bg-surface-secondary text-main border border-theme/40'
                                    }`}
                                    title={
                                      lang === 'zh'
                                        ? `切换至 P${globalIdx + 1} ${p.title || ''}`
                                        : `Switch to P${globalIdx + 1}`
                                    }
                                  >
                                    <div className="flex items-center gap-1.5 truncate min-w-0 flex-1">
                                      <span
                                        className={`text-[10px] px-1.5 py-0.2 rounded font-mono font-bold shrink-0 ${
                                          isPageActive ? 'bg-white/20 text-white' : 'bg-surface-secondary text-muted'
                                        }`}
                                      >
                                        P{globalIdx + 1}
                                      </span>
                                      <span className="truncate tracking-tight font-medium">
                                        {p.title || `${lang === 'zh' ? '页面' : 'Page'} ${globalIdx + 1}`}
                                      </span>
                                      {isSharedPage(p) && (
                                        <span
                                          data-testid="outline-shared-page-badge"
                                          className={`text-[9px] px-1 py-0.2 rounded font-bold shrink-0 ${
                                            isPageActive
                                              ? 'bg-white/20 text-white'
                                              : 'bg-sky-500/10 text-sky-600 border border-sky-500/20'
                                          }`}
                                          title={
                                            lang === 'zh'
                                              ? `共用页：${(p.segmentIds ?? []).length} 个环节共享`
                                              : `Shared across ${(p.segmentIds ?? []).length} segments`
                                          }
                                        >
                                          {lang === 'zh' ? '共用' : 'Shared'}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <span
                                        className={`text-[10px] px-1 py-0.2 rounded font-mono ${
                                          isPageActive ? 'bg-white/20 text-white' : 'text-muted'
                                        }`}
                                      >
                                        {pageElementsCount} {lang === 'zh' ? '组件' : 'items'}
                                      </span>
                                      {isPageActive && (
                                        <span className="text-[9px] font-bold px-1 py-0.2 rounded bg-white/25 text-white">
                                          {lang === 'zh' ? '当前' : 'Active'}
                                        </span>
                                      )}
                                      {/* 页级操作槽：插件可为单页提供备注 / 页级工具；点击不触发整行切页 */}
                                      <div
                                        className="flex items-center gap-1 empty:hidden"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <ExtensionPointRenderer
                                          slot="classroom.outline.page_action"
                                          slotProps={{
                                            page: p,
                                            pageIndex: globalIdx,
                                            isActive: isPageActive,
                                            segment: seg,
                                            lessonId: selectedLesson,
                                            segmentProgress: segProgress ? { segmentId: seg.id, ...segProgress } : null,
                                            lang,
                                          }}
                                        />
                                      </div>
                                    </div>
                                  </div>
                                );
                              })
                            ) : (
                              <div className="text-[11px] text-muted italic px-2 py-1.5 text-center bg-surface/50 rounded-lg border border-dashed border-theme/50">
                                {lang === 'zh' ? '本环节暂无独立页面' : 'No pages for this segment'}
                              </div>
                            )}
                            {/* 内置白板页面大纲也接受插件贡献（追加，不替换页列表） */}
                            <ExtensionPointRenderer
                              slot="classroom.outline"
                              slotProps={{
                                packId: 'whiteboard',
                                outlineContributionId: outline.outlineContributionId,
                                segment: seg,
                                lessonId: selectedLesson,
                                lang,
                              }}
                            />
                          </div>
                        );
                      })()}

                      {/* 环节步骤卡片动作扩展 */}
                      <ExtensionPointRenderer
                        slot="classroom.agenda.action"
                        slotProps={{
                          segment: seg,
                          isActive,
                          idx,
                          lessonId: selectedLesson,
                          lang,
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-xs text-muted italic py-6 text-center">
            {lang === 'zh' ? '请选择一个课节加载流程表' : 'Select a lesson to view schedule.'}
          </div>
        )}
      </div>

      {/* 底部轻量状态指示条 */}
      <div className="p-2 border-t border-theme/60 bg-surface-secondary/20 flex items-center justify-between text-xs shrink-0 select-none">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 text-muted">
          <LayoutGrid size={12} className="shrink-0 text-primary-ink/70" />
          <span className="text-[11px] truncate">
            {lang === 'zh' ? '白板:' : 'Page:'}{' '}
            <span className="font-semibold text-main">
              P{currentWhiteboardPage + 1}
              {whiteboardPages[currentWhiteboardPage]?.title
                ? ` (${whiteboardPages[currentWhiteboardPage].title})`
                : ''}
            </span>
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-muted shrink-0 text-[11px]">
          <Radio size={11} className="shrink-0 text-primary-ink" />
          <span className="font-semibold text-main truncate max-w-[90px]">
            {timelineSegments.find((s) => s.id === activeSegmentId)
              ? `#${timelineSegments.findIndex((s) => s.id === activeSegmentId) + 1} ${timelineSegments.find((s) => s.id === activeSegmentId)?.title}`
              : lang === 'zh'
                ? '未广播'
                : 'Idle'}
          </span>
        </div>
      </div>
    </div>
  );
}
