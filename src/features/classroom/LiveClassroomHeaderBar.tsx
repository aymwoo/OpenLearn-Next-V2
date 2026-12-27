import React, { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  School,
  ArrowLeftRight,
  Edit3,
  Eye,
  Shield,
  ShieldAlert,
  FileEdit,
  Presentation,
  MoreHorizontal,
  Dices,
  Sparkles,
} from 'lucide-react';
import { uiStore } from '../../store/uiStore';
import { classLockHint } from './class-session-lock';
import { CLASSROOM_TOOLBAR_FEATURES, useClassroomToolbarVisibility } from './classroomToolbarVisibility';
import { ExtensionPointRenderer } from '../../plugin-host/extension-point-renderer';
import { ClassroomCountdownWidget } from './ClassroomCountdownWidget';
import { EdgeLanStatusIndicator } from './ecosystem';
import type { LockMode } from '../../types/app';
import type { ClassroomSyncChannel } from '../../services/classroom-sync-channel';
import type { TeacherMiddleTab } from './map-teacher-middle-tab';
import { rememberActiveLesson } from './live-class-resume-memory';
import { formatLessonOptionLabel, useModePackCatalog } from './mode-pack/useModePackCatalog';

type EntryVariant = 'header' | 'menu';

const MENU_ROW_CLASS =
  'inline-flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-medium text-main hover:bg-surface-secondary cursor-pointer';
const HEADER_CHIP_CLASS =
  'inline-flex items-center gap-1 rounded-lg border border-theme bg-surface px-2 py-1 text-xs font-medium text-muted hover:bg-surface-secondary hover:text-main shrink-0 cursor-pointer';

/**
 * 顶栏内联弹出层：portal + fixed 定位，避免被横向滚动容器裁切。
 * 「更多」「课堂面板」共用同一套关闭逻辑（外部点击 / Escape）。
 */
function HeaderPopover({
  open,
  anchorRef,
  onClose,
  testId,
  panelId,
  width = 'w-44',
  children,
}: {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  testId: string;
  panelId: string;
  width?: string;
  children: React.ReactNode;
}) {
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const rect = anchorRef.current?.getBoundingClientRect();
    if (rect) setPos({ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) });
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (anchorRef.current?.contains(target)) return;
      if (target?.closest(`#${panelId}`)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose, anchorRef, panelId]);

  if (!open || !pos) return null;
  return createPortal(
    <div
      id={panelId}
      data-testid={testId}
      className={`fixed z-[70] flex ${width} max-h-[70vh] flex-col gap-1 overflow-y-auto rounded-xl border border-theme bg-surface p-2 shadow-xl`}
      style={{ top: pos.top, right: pos.right }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function LiveClassroomHeaderBar({
  lang,
  liveClassIsActive,
  classes,
  liveClassSelectedClassId,
  userReturnedToPortalRef,
  enteredClassroomRef,
  setEntryDecisionReady,
  setShowEntryPortal,
  setShowSessionManager,
  pendingLessonId,
  setPendingLessonId,
  lessons,
  selectedLesson,
  setIsSwitchLessonConfirmOpen,
  handleEditLesson,
  handleOpenStudentWindow,
  isStudentWindowOpen,
  isPresentationActive = false,
  presenterName = null,
  onOpenPresentation,
  onStopPresentation,
  isClassLocked,
  classLockMode,
  handleToggleClassLock,
  lockingClass,
  syncChannelRef,
  onlineStudentIds,
  liveClassAcknowledgedMap,
  onTimeRemainingChange,
  currentStageLabel = null,
  compact = false,
  classroomToolsOpen = false,
  onToggleClassroomTools,
  onOpenQuickPoll,
  onOpenRollCall,
  panelsMenu,
  leftSidebarCollapsed = false,
  onExpandLeftSidebar,
}: {
  lang: string;
  liveClassIsActive: boolean;
  classes: { id: string; name: string }[];
  liveClassSelectedClassId: string | null;
  userReturnedToPortalRef: MutableRefObject<boolean>;
  enteredClassroomRef: MutableRefObject<boolean>;
  setEntryDecisionReady: (v: boolean) => void;
  setShowEntryPortal: (v: boolean) => void;
  setShowSessionManager: (v: boolean) => void;
  pendingLessonId: string | null;
  setPendingLessonId: (v: string | null) => void;
  lessons: {
    id: string;
    title: string;
    mode_pack_id?: string | null;
    delivery_mode?: string | null;
  }[];
  selectedLesson: string | null;
  setIsSwitchLessonConfirmOpen: (v: boolean) => void;
  handleEditLesson: (lessonId: string) => void;
  handleOpenStudentWindow: () => void;
  isStudentWindowOpen: boolean;
  /** 学生演示中：顶栏显示演示者并允许教师随时停止（任何档位都不得隐藏）。 */
  isPresentationActive?: boolean;
  presenterName?: string | null;
  onOpenPresentation?: () => void;
  onStopPresentation?: () => void;
  isClassLocked: boolean;
  classLockMode: LockMode;
  handleToggleClassLock: (lock: boolean, mode?: 'full' | 'navigation') => Promise<void>;
  lockingClass: boolean;
  syncChannelRef: MutableRefObject<ClassroomSyncChannel | null>;
  onlineStudentIds: string[];
  liveClassAcknowledgedMap: Map<string, boolean>;
  /** 计时回落：由页面统一提供，快捷工具与白板工具栏倒计时共用。 */
  onTimeRemainingChange: (timeRemaining: number, isRunning: boolean) => void;
  /** 当前教学阶段名（纯状态展示，不占操作按钮预算）。 */
  currentStageLabel?: string | null;
  /** 白板课：标题直接用课题名；学案课保留「在线课堂」标题。 */
  compact?: boolean;
  /** 「课堂工具」面板的展开状态与切换回调（面板由 Cockpit 渲染）。 */
  classroomToolsOpen?: boolean;
  onToggleClassroomTools?: () => void;
  /** 极简常驻入口：直接触发课堂互动（弹窗由 Cockpit 持有）。 */
  onOpenQuickPoll?: () => void;
  onOpenRollCall?: () => void;
  /** 「课堂面板」下拉菜单；不传则不渲染入口。 */
  panelsMenu?: {
    middleTab: TeacherMiddleTab;
    hasSegmentMainExtension: boolean;
    currentActiveSegment?: { id: string; title?: string } | null;
    onSelect: (tab: TeacherMiddleTab) => void;
    onFinishTeaching: () => void;
  };
  /** 左栏是否收起（收起时顶栏提供「展开大纲」入口）。 */
  leftSidebarCollapsed?: boolean;
  onExpandLeftSidebar?: () => void;
}) {
  const panelsBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [panelsOpen, setPanelsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const { isEnabled, isPrimary, pinnedPlugins } = useClassroomToolbarVisibility();
  const modePacks = useModePackCatalog();
  const zh = lang === 'zh';
  const lessonTitle = lessons.find((item) => item.id === selectedLesson)?.title || (zh ? '未选择课节' : 'No lesson');

  /** 常驻 = 启用且被档位置顶；非常驻的顶栏入口统一进「更多」分组菜单。 */
  const isPrimaryEntry = (id: string) => isEnabled(id) && isPrimary(id);
  const isMoreEntry = (id: string) => isEnabled(id) && !isPrimary(id);

  const renderBackToPortal = (variant: EntryVariant) => (
    <button
      type="button"
      id={variant === 'header' ? 'live-classroom-back-to-portal' : undefined}
      onClick={() => {
        userReturnedToPortalRef.current = true;
        enteredClassroomRef.current = false;
        rememberActiveLesson(null);
        setEntryDecisionReady(true);
        setShowEntryPortal(true);
      }}
      className={variant === 'menu' ? MENU_ROW_CLASS : HEADER_CHIP_CLASS}
      title={
        zh ? '回到起始门户。进行中的课不能换班' : 'Back to the start portal. In-progress lessons stay on this class.'
      }
    >
      {zh ? '返回门户' : 'Back to portal'}
    </button>
  );

  const renderSessionManager = (variant: EntryVariant) => (
    <button
      type="button"
      id={variant === 'header' ? 'live-classroom-open-sessions' : undefined}
      onClick={() => setShowSessionManager(true)}
      className={variant === 'menu' ? MENU_ROW_CLASS : HEADER_CHIP_CLASS}
      title={zh ? '管理课堂历史与进行中会话' : 'Manage classroom sessions'}
    >
      {zh ? '会话档案' : 'Sessions'}
    </button>
  );

  const renderInContextDrawer = (variant: EntryVariant) => (
    <button
      type="button"
      id={variant === 'header' ? 'live-classroom-open-drawer' : undefined}
      onClick={() => uiStore.getState().setClassroomDrawerTab('plugins')}
      className={variant === 'menu' ? MENU_ROW_CLASS : HEADER_CHIP_CLASS}
      title={zh ? '课中快捷设置抽屉（插件/班级/系统设置免切白板）' : 'In-Class Settings Drawer'}
    >
      <span aria-hidden="true">⚙️</span>
      <span>{zh ? '课中设置' : 'Settings'}</span>
    </button>
  );

  const renderPresentationLauncher = (variant: EntryVariant) =>
    onOpenPresentation ? (
      <button
        type="button"
        onClick={onOpenPresentation}
        title={zh ? '指定学生演示' : 'Start student presentation'}
        aria-label={zh ? '指定学生演示' : 'Start student presentation'}
        className={
          variant === 'menu'
            ? MENU_ROW_CLASS
            : 'flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm transition-all hover:from-emerald-700 hover:to-teal-700 active:scale-95'
        }
      >
        {variant === 'menu' ? (
          <>
            <Presentation size={12} aria-hidden="true" />
            <span>{zh ? '学生演示' : 'Student presentation'}</span>
          </>
        ) : (
          <Presentation size={16} />
        )}
      </button>
    ) : null;

  const renderLessonSwitch = (variant: EntryVariant) => (
    <div className={variant === 'menu' ? 'flex flex-col gap-1.5' : 'flex items-center gap-1.5 shrink-0'}>
      <select
        id={variant === 'header' ? 'live-classroom-lesson-select' : undefined}
        aria-label={zh ? '选择授课课程' : 'Select lesson to teach'}
        value={pendingLessonId || ''}
        onChange={(e) => {
          const val = e.target.value === '' ? null : e.target.value;
          setPendingLessonId(val);
        }}
        className="bg-surface border border-theme rounded-lg text-xs font-semibold px-2.5 py-1.5 focus:ring-1 focus:ring-primary-theme text-main outline-none cursor-pointer hover:bg-surface-secondary transition-colors max-w-[180px] sm:max-w-[240px] truncate"
      >
        <option value="">{zh ? '-- 选择授课课节 --' : '-- Select Lesson --'}</option>
        {lessons.map((l) => (
          <option key={l.id} value={l.id}>
            {formatLessonOptionLabel(l, modePacks, zh ? 'zh' : 'en')}
          </option>
        ))}
      </select>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          id={variant === 'header' ? 'live-classroom-switch-lesson-btn' : undefined}
          disabled={!pendingLessonId || pendingLessonId === selectedLesson}
          onClick={() => setIsSwitchLessonConfirmOpen(true)}
          className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1.5 rounded-lg transition-all cursor-pointer ${
            pendingLessonId && pendingLessonId !== selectedLesson
              ? 'bg-primary-solid hover:opacity-90 text-white shadow-2xs ring-1 ring-primary-theme/50 active:scale-95'
              : 'bg-surface border border-theme/60 text-muted opacity-45 cursor-not-allowed'
          }`}
          title={
            pendingLessonId && pendingLessonId !== selectedLesson
              ? zh
                ? '点击切换上课课程（将弹出确认框）'
                : 'Switch lesson (confirmation needed)'
              : zh
                ? '在下拉框选择不同课程后点击切换'
                : 'Select a different lesson to switch'
          }
        >
          <ArrowLeftRight size={12} />
          <span>{zh ? '切换' : 'Switch'}</span>
        </button>

        {selectedLesson && (
          <button
            type="button"
            onClick={() => handleEditLesson(selectedLesson)}
            title={zh ? '进入此课程的课程编辑器' : 'Edit lesson in Lesson Editor'}
            className="inline-flex items-center gap-1 bg-surface border border-theme hover:border-primary-theme hover:bg-surface-secondary text-main text-xs font-semibold px-2 py-1.5 rounded-lg transition-colors cursor-pointer"
          >
            <Edit3 size={12} />
            <span>{zh ? '编辑' : 'Edit'}</span>
          </button>
        )}
      </div>
    </div>
  );

  const renderStudentWindow = (variant: EntryVariant) =>
    variant === 'menu' ? (
      <button type="button" onClick={handleOpenStudentWindow} className={MENU_ROW_CLASS}>
        <Eye size={12} aria-hidden="true" />
        <span>{zh ? '学生视角预览' : 'Student preview'}</span>
      </button>
    ) : (
      <button
        onClick={handleOpenStudentWindow}
        className={`w-8 h-8 rounded-lg transition-all cursor-pointer flex items-center justify-center relative shadow-sm active:scale-95 shrink-0 ${
          isStudentWindowOpen
            ? 'bg-emerald-600 hover:bg-emerald-700 text-white ring-2 ring-emerald-400/50 shadow-emerald-500/20'
            : 'bg-gradient-to-r from-pink-600 to-rose-600 hover:from-pink-700 hover:to-rose-700 text-white'
        }`}
        title={
          zh
            ? isStudentWindowOpen
              ? '学生端已联动 (独立Tab) - 点击激活'
              : '学生视角预览 (独立Tab) - 在新窗口中联动打开'
            : isStudentWindowOpen
              ? 'Student Linked (Focus Tab)'
              : 'Student Preview (New Tab)'
        }
        aria-label={
          zh
            ? isStudentWindowOpen
              ? '学生端已联动 (独立Tab)'
              : '学生视角预览 (独立Tab)'
            : isStudentWindowOpen
              ? 'Student Linked (Focus Tab)'
              : 'Student Preview (New Tab)'
        }
      >
        <Eye size={16} />
        {isStudentWindowOpen && (
          <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-300 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400"></span>
          </span>
        )}
      </button>
    );

  /**
   * 学生演示：演示进行中时无条件渲染（含停止按钮），不进「更多」、不受档位影响 ——
   * 教师必须随时能把课堂收回自己手里；未演示时才按档位决定启动入口的位置。
   */
  const presentationNode = isPresentationActive ? (
    <div className="flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2 text-white shadow-sm">
      <Presentation size={14} />
      <span className="max-w-[7rem] truncate text-xs font-bold">
        {presenterName || (zh ? '学生' : 'Student')}
        {zh ? ' 演示中' : ' presenting'}
      </span>
      <button
        type="button"
        onClick={onStopPresentation}
        className="ml-1 cursor-pointer rounded bg-white/20 px-1.5 py-0.5 text-[11px] font-bold hover:bg-white/30"
      >
        {zh ? '停止' : 'Stop'}
      </button>
    </div>
  ) : null;

  const quickPollNode =
    isPrimaryEntry('quick_poll') && onOpenQuickPoll ? (
      <button
        type="button"
        data-testid="header-quick-poll"
        onClick={onOpenQuickPoll}
        className="inline-flex items-center gap-1.5 rounded-lg border border-theme bg-surface px-2.5 py-1.5 text-xs font-semibold text-main hover:bg-surface-secondary transition-colors cursor-pointer shrink-0"
        title={zh ? '极速投票（发起课堂单选投票）' : 'Quick Poll'}
      >
        <Sparkles size={13} className="text-amber-700 dark:text-amber-400" aria-hidden="true" />
        <span>{zh ? '投票' : 'Poll'}</span>
      </button>
    ) : null;

  const rollCallNode =
    isPrimaryEntry('roll_call') && onOpenRollCall ? (
      <button
        type="button"
        data-testid="header-roll-call"
        onClick={onOpenRollCall}
        className="inline-flex items-center gap-1.5 rounded-lg border border-theme bg-surface px-2.5 py-1.5 text-xs font-semibold text-main hover:bg-surface-secondary transition-colors cursor-pointer shrink-0"
        title={zh ? '随机抽问与归因表现激励' : 'Random Pick & Attribution Points'}
      >
        <Dices size={13} className="text-indigo-500" aria-hidden="true" />
        <span>{zh ? '抽问' : 'Pick'}</span>
      </button>
    ) : null;

  /** 「更多」只收纳顶栏自有入口；Cockpit 内的互动工具仍在「课堂工具」面板里。 */
  const moreEntries = CLASSROOM_TOOLBAR_FEATURES.filter(
    (feature) =>
      (feature.id === 'back_to_portal' ||
        feature.id === 'session_manager' ||
        feature.id === 'in_context_drawer' ||
        feature.id === 'lesson_switch' ||
        feature.id === 'student_window' ||
        feature.id === 'student_presentation') &&
      isMoreEntry(feature.id),
  );

  const renderMoreEntry = (id: string) => {
    if (id === 'back_to_portal') return renderBackToPortal('menu');
    if (id === 'session_manager') return renderSessionManager('menu');
    if (id === 'in_context_drawer') return renderInContextDrawer('menu');
    if (id === 'lesson_switch') return renderLessonSwitch('menu');
    if (id === 'student_window') return renderStudentWindow('menu');
    if (id === 'student_presentation' && !isPresentationActive) return renderPresentationLauncher('menu');
    return null;
  };

  const hasMoreEntries = moreEntries.length > 0;

  return (
    <>
      <div className="bg-surface-secondary px-4 py-2.5 border-b border-theme flex items-center justify-between gap-3 shrink-0 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-2.5 select-none shrink-0 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="relative flex items-center justify-center">
              <span
                className={`w-3 h-3 rounded-full ${liveClassIsActive ? 'bg-emerald-500 animate-ping' : 'bg-rose-500'} absolute`}
              />
              <span
                className={`w-2 h-2 rounded-full ${liveClassIsActive ? 'bg-emerald-500' : 'bg-rose-500'} relative`}
              />
            </div>
            {compact ? (
              <h1
                data-testid="teacher-learning-topic"
                className="text-base font-semibold tracking-tight text-main truncate max-w-[14rem] sm:max-w-xs"
              >
                {lessonTitle}
              </h1>
            ) : (
              <h2 className="text-sm font-extrabold tracking-tight text-main flex items-center gap-2 shrink-0">
                {zh ? '🔴 在线课堂' : '🔴 Live Classroom'}
              </h2>
            )}
          </div>

          {compact && leftSidebarCollapsed && onExpandLeftSidebar ? (
            <button
              type="button"
              onClick={onExpandLeftSidebar}
              className="inline-flex items-center gap-1 text-xs font-bold px-2 py-1 rounded-lg border border-theme bg-surface text-primary-ink hover:bg-surface-secondary transition-colors cursor-pointer shrink-0"
              title={zh ? '展开环节大纲' : 'Expand outline'}
            >
              {zh ? '展开大纲' : 'Outline'}
            </button>
          ) : null}

          <div
            id="live-classroom-current-class-badge"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary-theme/10 border border-primary-theme/25 text-primary-ink text-xs font-bold select-none shrink-0"
            title={classLockHint(lang)}
            role="status"
          >
            <School size={12} className="shrink-0" />
            <span className="truncate max-w-[120px] sm:max-w-[160px]">
              {classes.find((c) => c.id === liveClassSelectedClassId)?.name || (zh ? '未分配班级' : 'No Class')}
            </span>
            <span
              data-testid="live-class-lock-hint"
              className="text-xs font-semibold text-muted truncate max-w-[140px]"
            >
              {classLockHint(lang)}
            </span>
          </div>

          {/* 当前教学阶段：纯状态展示，不占操作按钮预算。 */}
          {currentStageLabel ? (
            <span
              data-testid="header-current-stage"
              className="inline-flex items-center gap-1.5 rounded-full border border-theme bg-surface px-2.5 py-1 text-xs font-semibold text-main shrink-0"
              role="status"
              aria-label={zh ? `当前阶段：${currentStageLabel}` : `Current stage: ${currentStageLabel}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-primary-theme" aria-hidden="true" />
              <span className="truncate max-w-[8rem]">{currentStageLabel}</span>
            </span>
          ) : null}

          {isPrimaryEntry('lesson_switch') ? renderLessonSwitch('header') : null}
          {isPrimaryEntry('back_to_portal') ? renderBackToPortal('header') : null}
          {isPrimaryEntry('session_manager') ? renderSessionManager('header') : null}
          {isPrimaryEntry('in_context_drawer') ? renderInContextDrawer('header') : null}
        </div>

        <div className="flex items-center gap-2 ml-auto shrink-0">
          {isPrimaryEntry('student_window') ? renderStudentWindow('header') : null}
          {presentationNode}
          {!isPresentationActive && isPrimaryEntry('student_presentation')
            ? renderPresentationLauncher('header')
            : null}
          {rollCallNode}
          {quickPollNode}

          {isClassLocked ? (
            <div className="inline-flex rounded-lg shadow-sm shrink-0">
              <button
                onClick={() => handleToggleClassLock(false)}
                disabled={lockingClass || !selectedLesson || !liveClassSelectedClassId}
                className={`px-3 py-1.5 rounded-l-lg font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 shadow-sm transition-all active:scale-95 disabled:opacity-50 cursor-pointer shrink-0 text-white ${
                  classLockMode === 'navigation' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-rose-600 hover:bg-rose-700'
                }`}
                title={
                  zh
                    ? `${classLockMode === 'navigation' ? '答题锁定中' : '专注锁定中'} · 点击一键解锁全班`
                    : `${classLockMode === 'navigation' ? 'Answer Lock Active' : 'Focus Lock Active'} · Click to unlock`
                }
              >
                {classLockMode === 'navigation' ? <FileEdit size={12} /> : <ShieldAlert size={12} />}
                <span>
                  {classLockMode === 'navigation'
                    ? zh
                      ? '答题锁定 · 解锁'
                      : 'Answer Lock · Unlock'
                    : zh
                      ? '专注锁定 · 解锁'
                      : 'Focus Lock · Unlock'}
                </span>
              </button>
              <button
                onClick={() => handleToggleClassLock(true, classLockMode === 'navigation' ? 'full' : 'navigation')}
                disabled={lockingClass || !selectedLesson || !liveClassSelectedClassId}
                className={`px-2 py-1.5 rounded-r-lg font-bold text-[11px] flex items-center gap-1 transition-all active:scale-95 disabled:opacity-50 cursor-pointer shrink-0 text-white border-l border-white/20 ${
                  classLockMode === 'navigation' ? 'bg-amber-700 hover:bg-amber-800' : 'bg-rose-700 hover:bg-rose-800'
                }`}
                title={
                  classLockMode === 'navigation'
                    ? zh
                      ? '切换为全班专注锁定（只读跟随，禁止交互）'
                      : 'Switch to Full Focus Lock'
                    : zh
                      ? '切换为全班答题锁定（放开作答，禁止离开）'
                      : 'Switch to Answer Lock'
                }
              >
                <ArrowLeftRight size={11} />
                <span>
                  {classLockMode === 'navigation' ? (zh ? '切专注' : 'To Focus') : zh ? '切答题' : 'To Answer'}
                </span>
              </button>
            </div>
          ) : (
            <div className="inline-flex rounded-lg shadow-sm shrink-0">
              <button
                onClick={() => handleToggleClassLock(true, 'full')}
                disabled={lockingClass || !selectedLesson || !liveClassSelectedClassId}
                className="px-2.5 py-1.5 rounded-l-lg font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white transition-all active:scale-95 disabled:opacity-50 cursor-pointer shrink-0"
                title={
                  zh ? '全班专注锁定（只读跟随，限制离开）' : 'Class Focus Lock (Read-only, navigation restricted)'
                }
              >
                <Shield size={12} />
                <span>{zh ? '全班专注' : 'Focus Lock'}</span>
              </button>
              <button
                onClick={() => handleToggleClassLock(true, 'navigation')}
                disabled={lockingClass || !selectedLesson || !liveClassSelectedClassId}
                className="px-2.5 py-1.5 rounded-r-lg font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 bg-amber-600 hover:bg-amber-700 text-white border-l border-amber-700 transition-all active:scale-95 disabled:opacity-50 cursor-pointer shrink-0"
                title={
                  zh
                    ? '全班答题锁定（允许正常作答与输入，限制离开）'
                    : 'Class Answer Lock (Allow interaction/submissions)'
                }
              >
                <FileEdit size={12} />
                <span>{zh ? '答题锁定' : 'Answer Lock'}</span>
              </button>
            </div>
          )}

          {hasMoreEntries ? (
            <button
              ref={moreBtnRef}
              type="button"
              data-testid="teacher-header-more"
              aria-expanded={moreOpen}
              aria-controls="teacher-header-more-menu"
              onClick={() => setMoreOpen((open) => !open)}
              className="inline-flex items-center gap-1 rounded-lg border border-theme bg-surface px-2.5 py-1.5 text-xs font-semibold text-main hover:bg-surface-secondary transition-colors cursor-pointer shrink-0"
              title={zh ? '更多课堂入口' : 'More classroom entries'}
            >
              <MoreHorizontal size={14} aria-hidden="true" />
              <span>{zh ? '更多' : 'More'}</span>
            </button>
          ) : null}

          {panelsMenu ? (
            <button
              ref={panelsBtnRef}
              type="button"
              data-testid="teacher-whiteboard-panels"
              aria-expanded={panelsOpen}
              aria-controls="teacher-whiteboard-panel-menu"
              onClick={() => setPanelsOpen((open) => !open)}
              className="rounded-full px-3 py-1.5 text-sm font-medium cursor-pointer bg-white text-gray-800 border border-gray-200 shrink-0"
            >
              {zh ? '课堂面板' : 'Class panels'}
            </button>
          ) : null}

          {onToggleClassroomTools ? (
            <button
              type="button"
              data-testid="teacher-whiteboard-tools"
              aria-expanded={classroomToolsOpen}
              aria-controls="teacher-whiteboard-tools-panel"
              onClick={onToggleClassroomTools}
              className={`rounded-full px-3 py-1.5 text-sm font-medium cursor-pointer border shrink-0 ${
                classroomToolsOpen
                  ? 'bg-primary-solid text-white border-primary-theme'
                  : 'bg-white text-gray-800 border-gray-200'
              }`}
            >
              {zh ? '课堂工具' : 'Class tools'}
            </button>
          ) : null}

          {pinnedPlugins.length > 0 ? (
            <div
              data-testid="header-pinned-plugin-tools"
              className="flex items-center gap-1.5 shrink-0"
              role="group"
              aria-label={zh ? '已置顶的插件工具' : 'Pinned plugin tools'}
            >
              <ExtensionPointRenderer
                slot="classroom.toolbar.quick_action"
                slotProps={{ lessonId: selectedLesson, lang }}
                includeExtensionIds={pinnedPlugins}
              />
            </div>
          ) : null}

          {!compact ? (
            <>
              <EdgeLanStatusIndicator className="ml-1 shrink-0" />
              <ClassroomCountdownWidget
                variant="header"
                lessonId={selectedLesson}
                lang={zh ? 'zh' : 'en'}
                syncChannel={syncChannelRef.current}
                onlineStudentCount={onlineStudentIds?.length || liveClassAcknowledgedMap.size || 0}
                onTimeRemainingChange={onTimeRemainingChange}
              />
            </>
          ) : null}
        </div>
      </div>

      <HeaderPopover
        open={moreOpen}
        anchorRef={moreBtnRef}
        onClose={() => setMoreOpen(false)}
        testId="teacher-header-more-menu"
        panelId="teacher-header-more-menu"
        width="w-56"
      >
        {moreEntries.map((feature) => {
          const node = renderMoreEntry(feature.id);
          if (!node) return null;
          return (
            <div key={feature.id} className="flex flex-col gap-0.5">
              <span className="px-2 pt-1 text-2xs font-bold uppercase tracking-wide text-muted">
                {zh ? feature.zh : feature.en}
              </span>
              {node}
            </div>
          );
        })}
      </HeaderPopover>

      <HeaderPopover
        open={panelsOpen}
        anchorRef={panelsBtnRef}
        onClose={() => setPanelsOpen(false)}
        testId="teacher-whiteboard-panel-menu"
        panelId="teacher-whiteboard-panel-menu"
      >
        {panelsMenu ? (
          <>
            {(
              [
                { tab: 'whiteboard' as TeacherMiddleTab, label: zh ? '演示白板' : 'Whiteboard' },
                { tab: 'submissions' as TeacherMiddleTab, label: zh ? '学生提交数据' : 'Student Submissions' },
                { tab: 'assignment' as TeacherMiddleTab, label: zh ? '作业成绩评定' : 'Assignment Grades' },
                { tab: 'top_performers' as TeacherMiddleTab, label: zh ? '随堂测验榜' : 'Top Performers' },
                { tab: 'control' as TeacherMiddleTab, label: zh ? '控制' : 'Control' },
              ] as const
            ).map((item) => (
              <button
                key={item.tab}
                type="button"
                className={`text-left text-xs font-medium px-2 py-1 rounded-md hover:bg-surface-secondary cursor-pointer ${
                  panelsMenu.middleTab === item.tab ? 'text-primary-ink font-bold' : ''
                }`}
                onClick={() => {
                  panelsMenu.onSelect(item.tab);
                  setPanelsOpen(false);
                }}
              >
                {item.label}
              </button>
            ))}
            {panelsMenu.hasSegmentMainExtension && panelsMenu.currentActiveSegment ? (
              <button
                type="button"
                data-testid="teacher-active-segment-main-tab-btn"
                className={`text-left text-xs font-medium px-2 py-1 rounded-md hover:bg-surface-secondary cursor-pointer ${
                  panelsMenu.middleTab === 'segment_main' ? 'text-primary-theme font-bold' : ''
                }`}
                onClick={() => {
                  panelsMenu.onSelect('segment_main');
                  setPanelsOpen(false);
                }}
              >
                {panelsMenu.currentActiveSegment.title || (zh ? '环节工作区' : 'Segment Workspace')}
              </button>
            ) : null}
            <div className="my-1 h-px bg-theme" />
            <button
              type="button"
              className="text-left text-xs font-medium px-2 py-1 rounded-md hover:bg-surface-secondary cursor-pointer"
              onClick={() => {
                setPanelsOpen(false);
                panelsMenu.onFinishTeaching();
              }}
            >
              {zh ? '完成授课，进入课后' : 'Finish Teaching → Post-Class'}
            </button>
          </>
        ) : null}
      </HeaderPopover>
    </>
  );
}
