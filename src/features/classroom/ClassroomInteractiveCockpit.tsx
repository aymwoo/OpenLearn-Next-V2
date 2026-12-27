import React, { useState, useEffect, useCallback } from 'react';
import {
  Sparkles,
  Radio,
  Bell,
  CheckCircle2,
  FileBarChart2,
  MonitorPlay,
  Play,
  Check,
  RotateCcw,
  Users,
  Activity,
  ChevronRight,
  TrendingUp,
  Dices,
  Trophy,
  Save,
  Rocket,
  Trash2,
  Plus,
  Star,
  BookOpen,
  ArrowDownToLine,
  X,
  ClipboardList,
} from 'lucide-react';
import { ExtensionPointRenderer } from '../../plugin-host/extension-point-renderer';
import { ClassroomSkillLauncher } from './ClassroomSkillLauncher';
import { StageDisplayModal } from './StageDisplayModal';
import { useStageDisplayWindow } from './stage-display/useStageDisplayWindow';
import { PacingDashboardModal } from './PacingDashboardModal';
import { isTerminalResourceStatus } from '../../utils/polling-guard';
import { ClassroomAttributionModal } from './ClassroomAttributionModal';
import { ClassroomLeaderboardModal } from './ClassroomLeaderboardModal';
import { getOptionalSocket } from '../../services/socket-service';
import { useClassroomSessionSnapshot, type ClassroomSessionSnapshot } from '../../hooks/useClassroomSessionSnapshot';
import { useClassroomToolbarVisibility } from './classroomToolbarVisibility';
import { ClassroomToolbarQuickActions, type ClassroomQuickActionHandlers } from './ClassroomToolbarQuickActions';

/** 课堂活动运行实例在 Cockpit 的精简视图（Issue IL1C2T）。 */
interface ActiveActivityRunSummary {
  runId: string;
  activityId: string;
  activityTitle: string;
  activityType?: string;
  participants?: number;
}

/** Cockpit 活动清单条目（服务端 handler 提供，前端不认具体类型）。 */
interface ActivityCatalogItem {
  activityId: string;
  activityType: string;
  title: string;
  source: 'xuean' | 'assessment';
  meta?: Record<string, unknown>;
}

/** 课堂快捷互动（投票/抢答/签到/抽问）在统一清单里的登记项（Issue IL1C2T 阶段 3）。 */
interface QuickInteractionItem {
  key: string;
  activityType: string;
  title: string;
  description?: string;
  available?: boolean;
}

interface DiscussionPostLite {
  id: string;
  content: string;
  author_name?: string | null;
  created_at: number;
}

interface ActivityRunStartResponse {
  run?: ActiveActivityRunSummary | null;
  error?: string;
}

export interface ClassroomInteractiveCockpitProps {
  lessonId: string | null;
  lessonTitle?: string;
  classId?: string | null;
  lang?: 'zh' | 'en';
  addToast: (title: string, message: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  currentStage?: string;
  onStageChange?: (stage: string) => void;
  students?: any[];
  /** 白板课：阶段和互动按钮收进「课堂工具」，默认隐藏整条，由顶栏「课堂工具」按钮控制。 */
  compact?: boolean;
  /**
   * 面板是否默认收起（与 `compact` 解耦）。
   *
   * 极简/标准档默认收起，专业档在白板课之外展开；不传时沿用 `compact` 的旧语义，
   * 保证既有调用点与测试行为不变。
   */
  panelCollapsed?: boolean;
  /** 受控展开状态（顶栏按钮与面板共享）；不传时组件内部维护。 */
  toolsOpen?: boolean;
  onToolsOpenChange?: (open: boolean) => void;
  /** 「快捷工具」分组的处理函数（原顶栏平铺图标，Issue IL67I4 收进面板）。 */
  quickActions?: ClassroomQuickActionHandlers;
  /** 顶栏常驻入口需要直接唤起投票/抽问弹窗：由本组件把打开函数回填给调用方。 */
  actionsRef?: React.MutableRefObject<{
    openQuickPoll: () => void;
    openRollCall: () => void;
  } | null>;
}

/** 课程预设投票题数据结构 */
interface PresetPoll {
  id: string;
  lessonId: string;
  title: string;
  questionType: 'ABCD' | 'TF' | 'CUSTOM';
  options: string[];
  correctOption: string | null;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

// 与服务端 server/services/classroom-runtime-service.ts 保持一致的有限状态机流转白名单
export const ALLOWED_STAGE_TRANSITIONS: Record<string, string[]> = {
  PRE_CLASS_READY: ['IN_CLASS_TEACHING'],
  IN_CLASS_TEACHING: ['WRAP_UP_EXIT_TICKET'],
  WRAP_UP_EXIT_TICKET: ['IN_CLASS_TEACHING', 'ARCHIVED_REPORT'],
  ARCHIVED_REPORT: ['IN_CLASS_TEACHING', 'PRE_CLASS_READY'],
};

export function isStageTransitionAllowed(fromStage: string, toStage: string): boolean {
  if (fromStage === toStage) return true;
  const allowed = ALLOWED_STAGE_TRANSITIONS[fromStage] || [];
  return allowed.includes(toStage);
}

export function getStageTransitionBlockReason(
  fromStage: string,
  toStage: string,
  lang: 'zh' | 'en' = 'zh',
): string | null {
  if (fromStage === toStage) return null;
  if (fromStage === 'IN_CLASS_TEACHING' && toStage === 'PRE_CLASS_READY') {
    return lang === 'zh'
      ? '课堂正在授课中，无法直接退回课前；如需下课请推进至「结课通票」'
      : 'Cannot return to pre-class during active teaching. Proceed to Exit Ticket to conclude.';
  }
  if (fromStage === 'PRE_CLASS_READY' && (toStage === 'WRAP_UP_EXIT_TICKET' || toStage === 'ARCHIVED_REPORT')) {
    return lang === 'zh'
      ? '课堂尚未开始，请先点击「课中授课」开课'
      : 'Class has not started. Please start teaching first.';
  }
  if (fromStage === 'IN_CLASS_TEACHING' && toStage === 'ARCHIVED_REPORT') {
    return lang === 'zh'
      ? '请先推进至「结课通票」完成学生作答小结，再生成学情简报'
      : 'Please conclude via Exit Ticket before generating the final report.';
  }
  const allowed = ALLOWED_STAGE_TRANSITIONS[fromStage] || [];
  if (!allowed.includes(toStage)) {
    return lang === 'zh' ? '当前教学环节不允许直接切换至该阶段' : 'Direct transition to this stage is not allowed.';
  }
  return null;
}

/**
 * P3-3 回退开关：`?classroomPolling=legacy` 恢复改造前的 3 秒全量轮询。
 *
 * 默认走事件驱动快照（`useClassroomSessionSnapshot`）。保留开关是为了课堂现场
 * 出问题时能不改代码切回旧行为。
 */
export function isLegacyClassroomPollingEnabled(search?: string): boolean {
  const query = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  return new URLSearchParams(query).get('classroomPolling') === 'legacy';
}

export function ClassroomInteractiveCockpit({
  lessonId,
  lessonTitle,
  classId,
  lang = 'zh',
  addToast,
  currentStage: propStage,
  onStageChange,
  students = [],
  compact = false,
  panelCollapsed,
  toolsOpen: controlledToolsOpen,
  onToolsOpenChange,
  quickActions,
  actionsRef,
}: ClassroomInteractiveCockpitProps) {
  const [internalStage, setInternalStage] = useState<string>('IN_CLASS_TEACHING');
  const currentStage = propStage !== undefined ? propStage : internalStage;

  const setStage = (st: string) => {
    setInternalStage(st);
    onStageChange?.(st);
  };

  const [isStageModalOpen, setIsStageModalOpen] = useState(false);
  const [internalToolsOpen, setInternalToolsOpen] = useState(false);
  const toolsOpen = controlledToolsOpen !== undefined ? controlledToolsOpen : internalToolsOpen;
  const { isEnabled, isPrimary } = useClassroomToolbarVisibility();
  /** 面板默认是否收起：显式 `panelCollapsed` 优先，否则沿用白板课的 `compact` 语义。 */
  const panelHidden = (panelCollapsed ?? compact) && !toolsOpen;
  /**
   * 常驻顶栏的入口不在面板里重复出现（同一功能只保留一个主入口）；
   * 投票/抢答等的「进行中」状态控件仍留在面板，避免收掉之后无法结束。
   */
  const showInPanel = (id: string) => isEnabled(id) && !isPrimary(id);
  // 大屏展台走独立窗口；fallbackOpen 仅在浏览器拦截 window.open 时启用
  const {
    fallbackOpen: stageFallbackOpen,
    blocked: stageWindowBlocked,
    openStageWindow,
    closeFallback: closeStageFallback,
    clearBlockedHint: clearStageBlockedHint,
  } = useStageDisplayWindow();

  const handleOpenStageDisplay = () => {
    openStageWindow({
      lessonId: lessonId || '',
      lessonTitle,
      lang: lang === 'zh' ? 'zh' : 'en',
    });
  };
  const [isAttributionModalOpen, setIsAttributionModalOpen] = useState(false);
  const [isLeaderboardModalOpen, setIsLeaderboardModalOpen] = useState(false);
  const [isPollDialogOpen, setIsPollDialogOpen] = useState(false);
  const [pollTitle, setPollTitle] = useState('课堂极速单选投票');
  const [pollType, setPollType] = useState<'ABCD' | 'TF' | 'CUSTOM'>('ABCD');
  const [pollOptions, setPollOptions] = useState<string[]>(['A', 'B', 'C', 'D']);
  const [pollCorrectOption, setPollCorrectOption] = useState<string>('');
  const [presetPolls, setPresetPolls] = useState<PresetPoll[]>([]);
  const [isLoadingPresets, setIsLoadingPresets] = useState(false);
  const [activePoll, setActivePoll] = useState<any>(null);
  const [activeBuzzer, setActiveBuzzer] = useState<any>(null);
  /** 课堂活动运行实例（Issue IL1C2T）：教师发起后学生端弹出、大屏聚合展示。 */
  const [activeActivityRun, setActiveActivityRun] = useState<ActiveActivityRunSummary | null>(null);
  const [isActivityDialogOpen, setIsActivityDialogOpen] = useState(false);
  const [activityOptions, setActivityOptions] = useState<ActivityCatalogItem[]>([]);
  const [quickInteractions, setQuickInteractions] = useState<QuickInteractionItem[]>([]);
  const [isLoadingActivityOptions, setIsLoadingActivityOptions] = useState(false);
  const [activityDurationSeconds, setActivityDurationSeconds] = useState<number | null>(300);
  const [activityRunBusy, setActivityRunBusy] = useState(false);
  /** 讨论精选上屏（Issue IL1C2T 阶段 2）。 */
  const [isCurateDialogOpen, setIsCurateDialogOpen] = useState(false);
  const [curatePosts, setCuratePosts] = useState<DiscussionPostLite[]>([]);
  const [curateBusyPostId, setCurateBusyPostId] = useState<string | null>(null);
  const [pacingSignals, setPacingSignals] = useState({ TOO_FAST: 0, SLOW: 0, CONFUSED: 0, CLEAR: 0 });
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const [segmentTitles, setSegmentTitles] = useState<Record<string, string>>({});
  const [showPacingDashboard, setShowPacingDashboard] = useState(false);
  const [panoramicSummary, setPanoramicSummary] = useState<any>(null);
  const [showSummaryModal, setShowSummaryModal] = useState(false);
  // v0.6.1 审计 N-8：在线人数来自 stage/data 的 attendance.online（presence
  // 真实在线集合）—— 此前读 students[].online（字段不存在）恒为 0。
  const [onlineCount, setOnlineCount] = useState(0);

  // 顶栏极简常驻的「抽问 / 投票」按钮直接唤起本组件持有的弹窗（Issue IL67I4）。
  useEffect(() => {
    if (!actionsRef) return;
    actionsRef.current = {
      openQuickPoll: () => setIsPollDialogOpen(true),
      openRollCall: () => setIsAttributionModalOpen(true),
    };
    return () => {
      actionsRef.current = null;
    };
  }, [actionsRef]);

  // 轮询课堂阶段与实时数据
  // P3-3：默认改用事件驱动快照；`?classroomPolling=legacy` 保留旧 3 秒轮询。
  const [legacyPolling] = useState(() => isLegacyClassroomPollingEnabled());
  const snapshot: ClassroomSessionSnapshot = useClassroomSessionSnapshot(lessonId, { enabled: !legacyPolling });

  useEffect(() => {
    if (legacyPolling) return;
    if (snapshot.stage && snapshot.stage !== currentStage) setStage(snapshot.stage);
    if (snapshot.session?.current_segment_id) {
      setActiveSegmentId(snapshot.session.current_segment_id);
    }
    setActivePoll(snapshot.activePoll);
    setActiveBuzzer(snapshot.activeBuzzer);
    setActiveActivityRun(snapshot.activeActivityRun);
    setPacingSignals(snapshot.pacing);
    setOnlineCount(snapshot.onlineCount);
  }, [legacyPolling, snapshot, currentStage]);

  useEffect(() => {
    if (!lessonId || !legacyPolling) return;

    let mounted = true;
    let stopped = false;
    let interval: ReturnType<typeof setInterval> | null = null;
    const stopPolling = () => {
      stopped = true;
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
    };
    // v0.6.1 审计 R-2：代次守卫 —— 慢的旧响应不得覆盖新响应已写入的状态
    // （与教师端阶段推进乐观更新叠加时曾造成阶段视图抖动）
    let pollSeq = 0;
    const fetchSession = async () => {
      if (stopped) return;
      const seq = ++pollSeq;
      try {
        const res = await fetch(`/api/classroom/sessions/${lessonId}`);
        if (isTerminalResourceStatus(res.status)) {
          stopPolling();
          return;
        }
        if (res.ok && mounted && seq === pollSeq) {
          const json = await res.json();
          if (json.hasActiveSession) {
            if (json.stage) setStage(json.stage);
            if (json.session?.current_segment_id) {
              setActiveSegmentId(json.session.current_segment_id);
            }
          }
          setActivePoll(json.activePoll || null);
          setActiveBuzzer(json.activeBuzzer || null);
          setActiveActivityRun(json.activeActivityRun || null);
        }

        const stageRes = await fetch(`/api/classroom/stage/${lessonId}/data`);
        if (isTerminalResourceStatus(stageRes.status)) {
          stopPolling();
          return;
        }
        if (stageRes.ok && mounted && seq === pollSeq) {
          const stageJson = await stageRes.json();
          setPacingSignals(stageJson.pacing || { TOO_FAST: 0, SLOW: 0, CONFUSED: 0, CLEAR: 0 });
          if (typeof stageJson.attendance?.online === 'number') {
            setOnlineCount(stageJson.attendance.online);
          }
        }
      } catch (err) {
        // silent
      }
    };

    void fetchSession();
    if (!stopped) {
      interval = setInterval(() => void fetchSession(), 3000);
    }
    return () => {
      mounted = false;
      stopPolling();
    };
  }, [lessonId, legacyPolling]);

  // 加载课节环节名称字典
  useEffect(() => {
    if (!lessonId) return;
    fetch(`/api/lessons/${lessonId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.timeline) {
          try {
            const raw = typeof data.timeline === 'string' ? JSON.parse(data.timeline) : data.timeline;
            if (Array.isArray(raw)) {
              const map: Record<string, string> = {};
              raw.forEach((s: any) => {
                if (s?.id && s?.title) map[s.id] = s.title;
              });
              setSegmentTitles(map);
            }
          } catch (_) {}
        }
      })
      .catch(() => {});
  }, [lessonId]);

  // 监听即时学习节奏信号与教学环节广播
  useEffect(() => {
    const socket = getOptionalSocket();
    if (!socket || !lessonId) return;

    const handlePacingUpdated = (payload: any) => {
      if (payload?.lessonId === lessonId && payload?.summary) {
        setPacingSignals(payload.summary);
        if (payload?.segmentId) {
          setActiveSegmentId(payload.segmentId);
        }
      }
    };

    const handleSegmentChanged = (data: any) => {
      if (data?.lessonId === lessonId && data?.activeSegmentId) {
        setActiveSegmentId(data.activeSegmentId);
      }
    };

    socket.on('classroom:pacing_updated', handlePacingUpdated);
    socket.on('student-active-segment-changed', handleSegmentChanged);
    return () => {
      if (typeof socket.off === 'function') {
        socket.off('classroom:pacing_updated', handlePacingUpdated);
        socket.off('student-active-segment-changed', handleSegmentChanged);
      }
    };
  }, [lessonId]);

  // 获取当前课程的预设投票题库（必须早于 `if (!lessonId) return null` —— 保持 Hook 调用顺序恒定）
  const fetchPresetPolls = useCallback(async () => {
    if (!lessonId) return;
    setIsLoadingPresets(true);
    try {
      const res = await fetch(`/api/lessons/${lessonId}/preset-polls`);
      if (res.ok) {
        const json = await res.json();
        setPresetPolls(json.presets || []);
      }
    } catch {
      // 静默失败，不影响主流程
    } finally {
      setIsLoadingPresets(false);
    }
  }, [lessonId]);

  // 打开弹窗时自动拉取预设题库
  useEffect(() => {
    if (isPollDialogOpen) {
      fetchPresetPolls();
    }
  }, [isPollDialogOpen, fetchPresetPolls]);

  // 打开活动弹窗时拉取本课活动（Issue IL1C2T）
  const fetchActivityOptions = useCallback(async () => {
    if (!lessonId) return;
    setIsLoadingActivityOptions(true);
    try {
      const res = await fetch(`/api/classroom/sessions/${encodeURIComponent(lessonId)}/activity-catalog`);
      if (res.ok) {
        const json = (await res.json()) as {
          activities?: ActivityCatalogItem[];
          quickInteractions?: QuickInteractionItem[];
        };
        setActivityOptions(Array.isArray(json.activities) ? json.activities : []);
        setQuickInteractions(Array.isArray(json.quickInteractions) ? json.quickInteractions : []);
      }
    } catch {
      // 静默失败：弹窗内展示空态，不阻断上课
    } finally {
      setIsLoadingActivityOptions(false);
    }
  }, [lessonId]);

  useEffect(() => {
    if (isActivityDialogOpen) void fetchActivityOptions();
  }, [isActivityDialogOpen, fetchActivityOptions]);

  if (!lessonId) return null;

  // 阶段推进处理
  const handleStageTransition = async (stage: string) => {
    if (stage === currentStage) {
      return;
    }

    const blockReason = getStageTransitionBlockReason(currentStage, stage, lang as 'zh' | 'en');
    if (blockReason) {
      addToast(lang === 'zh' ? '阶段切换被拦截' : 'Stage Transition Blocked', blockReason, 'warning');
      return;
    }

    try {
      const res = await fetch(`/api/classroom/sessions/${lessonId}/stage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage, classId }),
      });

      if (res.ok) {
        setStage(stage);
        addToast(
          lang === 'zh' ? '课堂阶段已切换' : 'Classroom Stage Updated',
          lang === 'zh' ? `当前进入阶段：${stage}` : `Current stage: ${stage}`,
          'success',
        );

        if (stage === 'ARCHIVED_REPORT') {
          // 获取全景报告
          const reportRes = await fetch(`/api/classroom/sessions/${lessonId}/panoramic-report`);
          if (reportRes.ok) {
            const reportData = await reportRes.json();
            setPanoramicSummary(reportData);
            setShowSummaryModal(true);
          }
        }
      } else {
        const err = await res.json().catch(() => ({}));
        const rawError = err.error || '';
        let friendlyReason = rawError;
        if (rawError.includes('IN_CLASS_TEACHING -> PRE_CLASS_READY')) {
          friendlyReason =
            lang === 'zh'
              ? '课堂正在授课中，无法直接退回课前；如需下课请推进至「结课通票」'
              : 'Cannot return to pre-class during active teaching.';
        } else if (rawError.startsWith('Illegal transition')) {
          friendlyReason = lang === 'zh' ? '当前环节不允许此阶段流转，请按教学步骤推进' : rawError;
        }
        addToast(
          lang === 'zh' ? '阶段切换被拦截' : 'Stage Transition Blocked',
          friendlyReason || 'Check guards',
          'warning',
        );
      }
    } catch (e: any) {
      addToast('Error', e.message, 'error');
    }
  };

  // 切换题型时自动同步选项
  const handlePollTypeChange = (type: 'ABCD' | 'TF' | 'CUSTOM') => {
    setPollType(type);
    if (type === 'ABCD') {
      setPollOptions(['A', 'B', 'C', 'D']);
    } else if (type === 'TF') {
      setPollOptions(['正确', '错误']);
    }
    // CUSTOM 保留当前选项不变
    setPollCorrectOption('');
  };

  // 保存当前编辑器内容为预设题到本课程
  const handleSavePreset = async () => {
    if (!lessonId || !pollTitle.trim()) {
      addToast(
        lang === 'zh' ? '保存失败' : 'Save Failed',
        lang === 'zh' ? '题目标题不能为空' : 'Title required',
        'warning',
      );
      return;
    }
    try {
      const res = await fetch(`/api/lessons/${lessonId}/preset-polls`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: pollTitle,
          questionType: pollType,
          options: pollOptions,
          correctOption: pollCorrectOption || null,
        }),
      });
      if (res.ok) {
        addToast(
          lang === 'zh' ? '已保存' : 'Saved',
          lang === 'zh' ? '题目已保存到本课程题库' : 'Preset saved',
          'success',
        );
        fetchPresetPolls();
      }
    } catch (e: any) {
      addToast('Error', e.message, 'error');
    }
  };

  // 删除预设题
  const handleDeletePreset = async (presetId: string) => {
    if (!lessonId) return;
    try {
      await fetch(`/api/lessons/${lessonId}/preset-polls/${presetId}`, { method: 'DELETE' });
      setPresetPolls((prev) => prev.filter((p) => p.id !== presetId));
    } catch (e: any) {
      addToast('Error', e.message, 'error');
    }
  };

  // 将预设题载入编辑器
  const loadPresetToEditor = (preset: PresetPoll) => {
    setPollTitle(preset.title);
    setPollType(preset.questionType);
    setPollOptions([...preset.options]);
    setPollCorrectOption(preset.correctOption || '');
  };

  // 发起极速投票（使用当前编辑器中的数据）
  const handleStartQuickPoll = async (title?: string, qType?: string, opts?: string[], correctOpt?: string | null) => {
    try {
      const finalTitle = title || pollTitle;
      const finalType = qType || pollType;
      const finalOptions = opts || pollOptions;
      const finalCorrect = correctOpt !== undefined ? correctOpt : pollCorrectOption || null;

      const res = await fetch(`/api/classroom/sessions/${lessonId}/quick-poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: finalTitle,
          questionType: finalType,
          options: finalOptions,
          correctOption: finalCorrect,
        }),
      });

      if (res.ok) {
        const json = await res.json();
        setActivePoll(json.poll);
        setIsPollDialogOpen(false);
        addToast(
          lang === 'zh' ? '极速投票已启动' : 'Quick Poll Launched',
          lang === 'zh' ? '学生端已弹出作答卡，大屏展台同步更新' : 'Poll active for students',
          'success',
        );
      }
    } catch (e: any) {
      addToast('Error', e.message, 'error');
    }
  };

  // 结束当前投票
  const handleClosePoll = async () => {
    if (!activePoll) return;
    try {
      await fetch(`/api/classroom/sessions/${lessonId}/quick-poll/${activePoll.id}/close`, {
        method: 'POST',
      });
      setActivePoll(null);
      addToast(
        lang === 'zh' ? '投票已结束' : 'Poll Closed',
        lang === 'zh' ? '已汇总全班作答结果' : 'Results aggregated',
        'info',
      );
    } catch (e: any) {
      addToast('Error', e.message, 'error');
    }
  };

  // ── 课堂活动运行（Issue IL1C2T）：把已有学案活动搬上大屏 ────────────────
  const handleStartActivityRun = async (item: ActivityCatalogItem) => {
    if (!lessonId || activityRunBusy) return;
    setActivityRunBusy(true);
    try {
      const res = await fetch(`/api/classroom/sessions/${encodeURIComponent(lessonId)}/activity-runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          activityId: item.activityId,
          durationSeconds: activityDurationSeconds,
          ...(typeof item.meta?.assignmentId === 'string' ? { assignmentId: item.meta.assignmentId } : {}),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as ActivityRunStartResponse;
      if (!res.ok) {
        addToast(lang === 'zh' ? '发起失败' : 'Failed to start', json?.error || `HTTP ${res.status}`, 'error');
        return;
      }
      setActiveActivityRun(json.run ?? null);
      setIsActivityDialogOpen(false);
      addToast(
        lang === 'zh' ? '课堂活动已发起' : 'Activity Launched',
        lang === 'zh' ? '学生端已弹出作答卡，大屏展台同步聚合' : 'Students can answer now; the stage updates live',
        'success',
      );
    } catch (e: unknown) {
      addToast('Error', e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setActivityRunBusy(false);
    }
  };

  // 讨论「精选上屏」（Issue IL1C2T 阶段 2）：去标识后推大屏，正文由服务端回读
  const openCurateDialog = async () => {
    if (!activeActivityRun) return;
    setIsCurateDialogOpen(true);
    setCuratePosts([]);
    const localId = activeActivityRun.activityId.replace(/^xuean:/, '');
    try {
      const res = await fetch(`/api/lesson-activities/${encodeURIComponent(localId)}/discussions`);
      if (res.ok) {
        const rows = (await res.json().catch(() => [])) as DiscussionPostLite[];
        setCuratePosts(Array.isArray(rows) ? rows.slice(-40).reverse() : []);
      }
    } catch {
      // 静默失败：弹窗内展示空态
    }
  };

  const handleCuratePost = async (postId: string) => {
    if (!lessonId || !activeActivityRun || curateBusyPostId) return;
    setCurateBusyPostId(postId);
    try {
      const res = await fetch(
        `/api/classroom/sessions/${encodeURIComponent(lessonId)}/activity-runs/${encodeURIComponent(activeActivityRun.runId)}/curate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ postId }),
        },
      );
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        addToast(lang === 'zh' ? '上屏失败' : 'Failed to curate', json?.error || `HTTP ${res.status}`, 'error');
        return;
      }
      addToast(
        lang === 'zh' ? '已推上大屏' : 'Pushed to stage',
        lang === 'zh' ? '内容已去标识展示' : 'Shown de-identified',
        'success',
      );
    } catch (e: unknown) {
      addToast('Error', e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setCurateBusyPostId(null);
    }
  };

  const handleFinishActivityRun = async () => {
    if (!lessonId || !activeActivityRun || activityRunBusy) return;
    setActivityRunBusy(true);
    try {
      const res = await fetch(`/api/classroom/sessions/${lessonId}/activity-runs/${activeActivityRun.runId}/finish`, {
        method: 'POST',
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        addToast(lang === 'zh' ? '结束失败' : 'Failed to finish', json?.error || `HTTP ${res.status}`, 'error');
        return;
      }
      setActiveActivityRun(null);
      addToast(
        lang === 'zh' ? '活动已结束' : 'Activity Ended',
        lang === 'zh' ? '已汇总本次课堂作答' : 'Results aggregated',
        'info',
      );
    } catch (e: unknown) {
      addToast('Error', e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setActivityRunBusy(false);
    }
  };

  // 发起毫秒抢答
  const handleStartBuzzer = async () => {
    try {
      const res = await fetch(`/api/classroom/sessions/${lessonId}/buzzer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '全班极速抢答' }),
      });

      if (res.ok) {
        const json = await res.json();
        setActiveBuzzer(json.buzzer);
        addToast(
          lang === 'zh' ? '抢答器已激活' : 'Buzzer Ready',
          lang === 'zh' ? '学生端已出现红色抢答按钮' : 'Students can buzz now',
          'success',
        );
      }
    } catch (e: any) {
      addToast('Error', e.message, 'error');
    }
  };

  // 重置抢答器
  const handleResetBuzzer = async () => {
    if (!activeBuzzer) return;
    try {
      await fetch(`/api/classroom/sessions/${lessonId}/buzzer/${activeBuzzer.id}/reset`, {
        method: 'POST',
      });
      setActiveBuzzer((prev: any) => (prev ? { ...prev, status: 'READY', winner_student_id: null } : null));
      addToast(lang === 'zh' ? '抢答已重置' : 'Buzzer Reset', '', 'info');
    } catch (e: any) {
      addToast('Error', e.message, 'error');
    }
  };

  const stages = [
    { id: 'PRE_CLASS_READY', labelZh: '课前就绪', labelEn: 'Pre-Class' },
    { id: 'IN_CLASS_TEACHING', labelZh: '课中授课', labelEn: 'Teaching' },
    { id: 'WRAP_UP_EXIT_TICKET', labelZh: '结课通票', labelEn: 'Exit Ticket' },
    { id: 'ARCHIVED_REPORT', labelZh: '学情简报', labelEn: 'Report' },
  ];

  return (
    <>
      <ExtensionPointRenderer slot="classroom.alert.banner" slotProps={{ classId, lessonId, currentStage }} />
      {/* 面板由顶栏「课堂工具」按钮控制；收起时完全隐藏，不占首屏按钮预算（Issue IL67I4）。 */}
      <div
        id="classroom-interactive-cockpit"
        className={panelHidden ? 'hidden' : 'bg-surface border-b border-border/80'}
      >
        <div
          id="teacher-whiteboard-tools-panel"
          data-testid="teacher-whiteboard-tools-panel"
          data-open={panelHidden ? 'false' : 'true'}
          hidden={panelHidden}
          className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 select-none text-xs transition-colors"
        >
          {/* 阶段控制导航 (Stepper) */}
          {isEnabled('stage_stepper') && (
            <div
              data-testid="classroom-stage-stepper"
              className="flex items-center gap-1.5 bg-surface-secondary/70 p-1 rounded-xl border border-border/60 shadow-3xs"
            >
              {stages.map((st, idx) => {
                const isActive = currentStage === st.id;
                const canTransition = isActive || isStageTransitionAllowed(currentStage, st.id);
                const blockReason = getStageTransitionBlockReason(currentStage, st.id, lang as 'zh' | 'en');
                const tooltip = isActive
                  ? lang === 'zh'
                    ? '当前处于此阶段'
                    : 'Current stage'
                  : canTransition
                    ? lang === 'zh'
                      ? `点击切换至 ${st.labelZh}`
                      : `Switch to ${st.labelEn}`
                    : blockReason || (lang === 'zh' ? '当前环节不可直接切换' : 'Not available directly');

                return (
                  <button
                    key={st.id}
                    disabled={!canTransition}
                    aria-disabled={!canTransition}
                    title={tooltip}
                    onClick={() => handleStageTransition(st.id)}
                    className={`px-3 py-1.5 rounded-lg font-bold flex items-center gap-1.5 transition-all ${
                      isActive
                        ? 'bg-primary-solid text-white shadow-sm ring-2 ring-primary-theme/20 cursor-default'
                        : canTransition
                          ? 'text-muted hover:text-foreground hover:bg-surface cursor-pointer'
                          : 'opacity-40 text-muted/60 cursor-not-allowed hover:bg-transparent'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full flex items-center justify-center text-[11px] font-bold ${
                        isActive ? 'bg-white/20' : canTransition ? 'bg-foreground/10' : 'bg-muted/20'
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <span>{lang === 'zh' ? st.labelZh : st.labelEn}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* 中部快捷互动栏 */}
          <div className="flex items-center gap-2">
            {/* 口播单选投票 */}
            {isEnabled('quick_poll') &&
              (activePoll && activePoll.status === 'ACTIVE' ? (
                compact ? null : (
                  <button
                    onClick={handleClosePoll}
                    className="px-3 py-1.5 bg-amber-700 text-white font-bold rounded-lg hover:bg-amber-800 transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer animate-pulse"
                  >
                    <CheckCircle2 size={13} />
                    <span>
                      {lang === 'zh'
                        ? `结束投票 (${activePoll.totalVotes || 0}人)`
                        : `Close Poll (${activePoll.totalVotes || 0})`}
                    </span>
                  </button>
                )
              ) : showInPanel('quick_poll') ? (
                <button
                  onClick={() => setIsPollDialogOpen(true)}
                  className="px-3 py-1.5 bg-surface-secondary hover:bg-surface border border-border/80 text-foreground font-semibold rounded-lg transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer"
                >
                  <Sparkles size={13} className="text-amber-700 dark:text-amber-400" />
                  <span>{lang === 'zh' ? '极速投票' : 'Quick Poll'}</span>
                </button>
              ) : null)}

            {/* 课堂活动运行：把学案问卷/活动一键搬上讲台大屏（Issue IL1C2T） */}
            {isEnabled('activity_run') &&
              (activeActivityRun ? (
                compact ? null : (
                  <>
                    {activeActivityRun.activityType === 'discussion' && (
                      <button
                        onClick={() => void openCurateDialog()}
                        className="px-3 py-1.5 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-bold rounded-lg hover:bg-indigo-500/20 transition-colors flex items-center gap-1.5 cursor-pointer"
                        title={lang === 'zh' ? '精选讨论内容上屏' : 'Curate a post to the stage'}
                      >
                        <ClipboardList size={13} />
                        <span>{lang === 'zh' ? '精选上屏' : 'Curate'}</span>
                      </button>
                    )}
                    <button
                      onClick={handleFinishActivityRun}
                      disabled={activityRunBusy}
                      className="px-3 py-1.5 bg-indigo-700 text-white font-bold rounded-lg hover:bg-indigo-800 transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer disabled:opacity-60"
                      title={lang === 'zh' ? '结束当前课堂活动' : 'Finish the running activity'}
                    >
                      <ClipboardList size={13} />
                      <span>
                        {lang === 'zh'
                          ? `结束活动 (${activeActivityRun.participants || 0}人)`
                          : `Finish Activity (${activeActivityRun.participants || 0})`}
                      </span>
                    </button>
                  </>
                )
              ) : showInPanel('activity_run') ? (
                <button
                  onClick={() => setIsActivityDialogOpen(true)}
                  className="px-3 py-1.5 bg-surface-secondary hover:bg-surface border border-border/80 text-foreground font-semibold rounded-lg transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer"
                  title={
                    lang === 'zh' ? '从本课学案中选择活动，搬上大屏实时聚合' : 'Launch a lesson activity on the stage'
                  }
                >
                  <ClipboardList size={13} className="text-indigo-600 dark:text-indigo-400" />
                  <span>{lang === 'zh' ? '发起活动' : 'Lesson Activity'}</span>
                </button>
              ) : null)}

            {/* 毫秒抢答器 */}
            {isEnabled('buzzer') &&
              (activeBuzzer ? (
                compact ? null : (
                  <button
                    onClick={handleResetBuzzer}
                    className="px-3 py-1.5 bg-rose-600 text-white font-bold rounded-lg hover:bg-rose-700 transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer"
                  >
                    <RotateCcw size={13} />
                    <span>{lang === 'zh' ? '重置抢答' : 'Reset Buzzer'}</span>
                  </button>
                )
              ) : showInPanel('buzzer') ? (
                <button
                  onClick={handleStartBuzzer}
                  className="px-3 py-1.5 bg-surface-secondary hover:bg-surface border border-border/80 text-foreground font-semibold rounded-lg transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer"
                >
                  <Bell size={13} className="text-rose-700 dark:text-rose-400" />
                  <span>{lang === 'zh' ? '发起抢答' : 'Start Buzzer'}</span>
                </button>
              ) : null)}

            {/* 结课通票快捷按钮 */}
            {showInPanel('exit_ticket') && (
              <button
                onClick={() => handleStageTransition('WRAP_UP_EXIT_TICKET')}
                className="px-3 py-1.5 bg-surface-secondary hover:bg-surface border border-border/80 text-foreground font-semibold rounded-lg transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer"
                title="发起 60 秒下课通票"
              >
                <CheckCircle2 size={13} className="text-indigo-500" />
                <span>{lang === 'zh' ? '60s 通票' : 'Exit Ticket'}</span>
              </button>
            )}

            {/* 大屏展台：主路径是「新开独立窗口」投到副屏/投影，
            弹窗被拦截时降级为同页模态框（见 useStageDisplayWindow） */}
            {showInPanel('stage_display') && (
              <button
                onClick={handleOpenStageDisplay}
                className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/40 dark:hover:bg-blue-900/50 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 font-bold rounded-lg transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer"
                title={
                  lang === 'zh'
                    ? '新开窗口投放大屏展台到副屏/投影，授课界面留在当前窗口'
                    : 'Open the stage display in a new window for a second screen'
                }
              >
                <MonitorPlay size={13} className="text-blue-500" />
                <span>{lang === 'zh' ? '打开大屏展台' : 'Stage Display'}</span>
              </button>
            )}

            {/* 随机抽问与归因加分 (Stitch 88b094e6) */}
            {showInPanel('roll_call') && (
              <button
                onClick={() => setIsAttributionModalOpen(true)}
                className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/50 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 font-bold rounded-lg transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer"
                title={lang === 'zh' ? '随机抽问与归因表现激励' : 'Random Pick & Attribution Points'}
              >
                <Dices size={13} className="text-indigo-500" />
                <span>{lang === 'zh' ? '随机抽问' : 'Roll Call'}</span>
              </button>
            )}

            {/* 班级积分榜 (Stitch 00e4f919) */}
            {showInPanel('leaderboard') && (
              <button
                onClick={() => setIsLeaderboardModalOpen(true)}
                className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-900/50 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 font-bold rounded-lg transition-colors flex items-center gap-1.5 shadow-3xs cursor-pointer"
                title={lang === 'zh' ? '全班积分榜与小组联赛' : 'Class Points & Team Leaderboard'}
              >
                <Trophy size={13} className="text-amber-700 dark:text-amber-400" />
                <span>{lang === 'zh' ? '积分榜' : 'Leaderboard'}</span>
              </button>
            )}

            {/* 快捷工具分组：原顶栏平铺的图标按钮统一收进面板（Issue IL67I4） */}
            {quickActions ? (
              <ClassroomToolbarQuickActions
                lang={lang === 'zh' ? 'zh' : 'en'}
                selectedLesson={lessonId}
                {...quickActions}
              />
            ) : null}

            {/* 扩展卡槽：第三方插件注册自定义快捷互动 */}
            <ExtensionPointRenderer
              slot="classroom.quick_activity"
              slotProps={{
                lessonId,
                classId,
                stage: currentStage,
              }}
            />
            <ExtensionPointRenderer
              slot="classroom.cockpit.drawer.item"
              slotProps={{
                lessonId,
                classId,
                stage: currentStage,
              }}
            />

            {/* 扩展卡槽：第三方插件注册顶栏操作 */}
            <ClassroomSkillLauncher
              lessonId={lessonId}
              classId={classId}
              stage={currentStage}
              lang={lang}
              addToast={addToast}
            />
            <ExtensionPointRenderer
              slot="classroom.topbar.action"
              slotProps={{
                lessonId,
                classId,
                stage: currentStage,
              }}
            />
            <ExtensionPointRenderer
              slot="classroom.topbar.pill"
              slotProps={{
                lessonId,
                classId,
                stage: currentStage,
              }}
            />
          </div>

          {/* 右侧：节奏晴雨表指示器（点击打开实时情绪仪表盘） */}
          <div className="flex items-center gap-2 pl-2 border-l border-border/60">
            {/* 全局顶栏右侧快捷动作扩展 */}
            <ExtensionPointRenderer
              slot="classroom.header.action"
              slotProps={{
                lessonId,
                classId,
                stage: currentStage,
              }}
            />

            {isEnabled('pacing_barometer') && (
              <button
                onClick={() => setShowPacingDashboard(true)}
                className="flex items-center gap-1.5 px-2 py-1 rounded-xl hover:bg-surface-secondary transition-colors cursor-pointer group"
                title={lang === 'zh' ? '打开课堂反馈情绪仪表盘' : 'Open feedback dashboard'}
              >
                <div className="flex items-center gap-1 text-[11px] font-semibold text-muted group-hover:text-main">
                  <TrendingUp size={12} className="text-primary-ink" />
                  <span>{lang === 'zh' ? '节奏晴雨表:' : 'Barometer:'}</span>
                  {activeSegmentId && segmentTitles[activeSegmentId] && (
                    <span className="text-xs text-primary-ink font-medium truncate max-w-[100px]">
                      [{segmentTitles[activeSegmentId]}]
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-bold text-[11px]"
                    title="理解 / 节奏适宜"
                  >
                    💡 {pacingSignals.CLEAR || 0}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 font-bold text-[11px]"
                    title="困惑"
                  >
                    ❓ {pacingSignals.CONFUSED || 0}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-700 dark:text-rose-400 font-bold text-[11px]"
                    title="慢一点（讲太快）"
                  >
                    🐇 {pacingSignals.TOO_FAST || 0}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 font-bold text-[11px]"
                    title="快一点（讲太慢）"
                  >
                    🐢 {pacingSignals.SLOW || 0}
                  </span>
                </div>
              </button>
            )}
          </div>
        </div>

        {/* 课堂反馈情绪实时仪表盘 */}
        {showPacingDashboard && lessonId && (
          <PacingDashboardModal
            lessonId={lessonId}
            lang={lang === 'zh' ? 'zh' : 'en'}
            signals={pacingSignals}
            onlineCount={onlineCount}
            onClose={() => setShowPacingDashboard(false)}
            activeSegmentTitle={activeSegmentId ? segmentTitles[activeSegmentId] : null}
          />
        )}

        {/* 大屏展台：独立窗口（主路径）。下方模态框仅作弹窗被拦截时的降级展示。 */}
        <StageDisplayModal
          isOpen={isStageModalOpen || stageFallbackOpen}
          onClose={() => {
            setIsStageModalOpen(false);
            closeStageFallback();
            clearStageBlockedHint();
          }}
          lessonId={lessonId}
          lessonTitle={lessonTitle}
          lang={lang}
        />

        {/* 弹窗被拦截时明确告知：否则教师会以为按钮坏了 */}
        {stageWindowBlocked && (
          <div
            data-testid="stage-window-blocked-hint"
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[10001] px-4 py-3 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-700 dark:text-amber-300 text-xs font-semibold flex items-center gap-3 shadow-2xl backdrop-blur-md"
            role="alert"
          >
            <span>
              {lang === 'zh'
                ? '浏览器拦截了新窗口，已临时在当前页展示。请在地址栏放行弹窗后可再次打开独立展台。'
                : 'The new window was blocked; showing the stage inline. Allow pop-ups to open it in a separate window.'}
            </span>
            <button
              onClick={clearStageBlockedHint}
              className="shrink-0 px-2 py-1 rounded-lg border border-amber-500/40 hover:bg-amber-500/20 transition-colors cursor-pointer"
            >
              {lang === 'zh' ? '知道了' : 'Got it'}
            </button>
          </div>
        )}

        {/* 课堂抽问与归因表现激励弹窗 (Stitch 88b094e6) */}
        <ClassroomAttributionModal
          isOpen={isAttributionModalOpen}
          onClose={() => setIsAttributionModalOpen(false)}
          classId={classId ?? null}
          lessonId={lessonId}
          students={students}
          lang={lang}
          addToast={addToast}
          onOpenLeaderboard={() => setIsLeaderboardModalOpen(true)}
        />

        {/* 班级积分榜与小组联赛弹窗 (Stitch 00e4f919) */}
        <ClassroomLeaderboardModal
          isOpen={isLeaderboardModalOpen}
          onClose={() => setIsLeaderboardModalOpen(false)}
          classId={classId ?? null}
          lessonId={lessonId}
          students={students}
          lang={lang}
          addToast={addToast}
          onSelectStudentToAward={() => {
            setIsLeaderboardModalOpen(false);
            setIsAttributionModalOpen(true);
          }}
        />

        {/* 课堂活动发起对话框（Issue IL1C2T）：只列本课已发布的 survey 活动 */}
        {isActivityDialogOpen && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div
              data-testid="classroom-activity-run-dialog"
              className="bg-surface rounded-2xl border border-border p-6 w-full max-w-lg shadow-xl flex flex-col gap-4 max-h-[85vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-base text-foreground flex items-center gap-2">
                  <ClipboardList size={18} className="text-indigo-600 dark:text-indigo-400" />
                  <span>{lang === 'zh' ? '发起课堂活动' : 'Launch Classroom Activity'}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setIsActivityDialogOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-surface-secondary text-muted hover:text-foreground transition-colors cursor-pointer"
                  aria-label={lang === 'zh' ? '关闭' : 'Close'}
                >
                  <X size={16} />
                </button>
              </div>

              <p className="text-xs text-muted leading-relaxed">
                {lang === 'zh'
                  ? '清单覆盖本课学案的问卷 / 讨论 / 填表与已发布测评。学生端即时弹出作答卡，大屏按本次运行实时聚合；文本内容只统计份数，讨论原文需教师「精选上屏」。'
                  : 'Covers surveys, discussions, forms and assessments in this lesson. The stage aggregates live; discussion text is shown only after you curate it.'}
              </p>

              <div className="flex flex-col gap-1.5">
                <label className="font-semibold text-muted text-xs" htmlFor="activity-run-duration">
                  {lang === 'zh' ? '作答时限' : 'Time limit'}
                </label>
                <select
                  id="activity-run-duration"
                  value={activityDurationSeconds ?? ''}
                  onChange={(e) => setActivityDurationSeconds(e.target.value === '' ? null : Number(e.target.value))}
                  className="w-full px-3 py-2 bg-surface-secondary border border-border rounded-lg text-foreground text-sm cursor-pointer"
                >
                  <option value="">{lang === 'zh' ? '不限时（手动结束）' : 'No limit (finish manually)'}</option>
                  <option value={120}>{lang === 'zh' ? '2 分钟' : '2 minutes'}</option>
                  <option value={300}>{lang === 'zh' ? '5 分钟' : '5 minutes'}</option>
                  <option value={600}>{lang === 'zh' ? '10 分钟' : '10 minutes'}</option>
                </select>
              </div>

              <div className="flex flex-col gap-2">
                {isLoadingActivityOptions ? (
                  <div className="text-xs text-muted text-center py-4">
                    {lang === 'zh' ? '正在读取本课活动…' : 'Loading activities…'}
                  </div>
                ) : activityOptions.length === 0 ? (
                  <div className="text-xs text-muted text-center py-4">
                    {lang === 'zh'
                      ? '本课还没有可发起的学案活动或测评，请先在学案编辑器中添加「调查 / 讨论 / 填表」活动。'
                      : 'No launchable activities or assessments in this lesson yet.'}
                  </div>
                ) : (
                  activityOptions.map((activity) => (
                    <button
                      key={`${activity.source}:${activity.activityId}`}
                      type="button"
                      disabled={activityRunBusy}
                      onClick={() => void handleStartActivityRun(activity)}
                      className="w-full text-left px-3 py-2.5 rounded-lg border border-border/70 bg-surface-secondary/50 hover:bg-primary-theme/10 hover:border-primary-theme transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                          {activity.activityType === 'survey'
                            ? lang === 'zh'
                              ? '问卷'
                              : 'Survey'
                            : activity.activityType === 'discussion'
                              ? lang === 'zh'
                                ? '讨论'
                                : 'Discussion'
                              : activity.activityType === 'form'
                                ? lang === 'zh'
                                  ? '填表'
                                  : 'Form'
                                : activity.activityType === 'assessment'
                                  ? lang === 'zh'
                                    ? '测评'
                                    : 'Assessment'
                                  : activity.activityType}
                        </span>
                        <span className="text-sm font-semibold text-foreground truncate">{activity.title}</span>
                      </div>
                      <div className="text-[11px] text-muted mt-1">
                        {lang === 'zh' ? '点击立即发起并同步大屏' : 'Click to launch and sync the stage'}
                      </div>
                    </button>
                  ))
                )}
              </div>

              {quickInteractions.length > 0 && (
                <div className="flex flex-col gap-2 pt-1 border-t border-border/60">
                  <div className="text-[11px] font-bold text-muted uppercase tracking-wide">
                    {lang === 'zh' ? '课堂快捷互动' : 'Quick interactions'}
                  </div>
                  {quickInteractions.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      disabled={item.available === false}
                      onClick={() => {
                        setIsActivityDialogOpen(false);
                        setIsPollDialogOpen(true);
                      }}
                      className="w-full text-left px-3 py-2.5 rounded-lg border border-dashed border-border bg-surface-secondary/30 hover:border-primary-theme transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                          {lang === 'zh' ? '原面板' : 'Panel'}
                        </span>
                        <span className="text-sm font-semibold text-foreground truncate">{item.title}</span>
                      </div>
                      <div className="text-[11px] text-muted mt-1">
                        {item.available === false
                          ? lang === 'zh'
                            ? '当前不可用（未安装对应课堂互动插件）'
                            : 'Unavailable (plugin not installed)'
                          : item.description || (lang === 'zh' ? '打开快捷互动面板' : 'Open the quick panel')}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 讨论精选上屏（Issue IL1C2T 阶段 2）：只推去标识文本，不带头像/姓名 */}
        {isCurateDialogOpen && activeActivityRun && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div
              data-testid="classroom-curate-dialog"
              className="bg-surface rounded-2xl border border-border p-6 w-full max-w-lg shadow-xl flex flex-col gap-4 max-h-[85vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-base text-foreground flex items-center gap-2">
                  <ClipboardList size={18} className="text-indigo-600 dark:text-indigo-400" />
                  <span>{lang === 'zh' ? '精选讨论上屏' : 'Curate to Stage'}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setIsCurateDialogOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-surface-secondary text-muted hover:text-foreground transition-colors cursor-pointer"
                  aria-label={lang === 'zh' ? '关闭' : 'Close'}
                >
                  <X size={16} />
                </button>
              </div>
              <p className="text-xs text-muted leading-relaxed">
                {lang === 'zh'
                  ? '上屏内容会去掉姓名与账号，只显示正文；操作会记入课堂事件审计。'
                  : 'Posted content is shown without author identity; the action is audited.'}
              </p>
              {curatePosts.length === 0 ? (
                <div className="text-xs text-muted text-center py-6">
                  {lang === 'zh' ? '本次运行还没有讨论内容。' : 'No posts in this run yet.'}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {curatePosts.map((post) => (
                    <div
                      key={post.id}
                      className="flex items-start gap-3 p-3 rounded-lg border border-border/70 bg-surface-secondary/40"
                    >
                      <p className="flex-1 text-xs text-foreground leading-relaxed line-clamp-3">{post.content}</p>
                      <button
                        type="button"
                        disabled={curateBusyPostId === post.id}
                        onClick={() => void handleCuratePost(post.id)}
                        className="shrink-0 px-2.5 py-1 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                      >
                        {lang === 'zh' ? '上屏' : 'Show'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 极速出题配置对话框（含预设题库 + 灵活编辑器） */}
        {isPollDialogOpen && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div
              data-testid="classroom-quick-poll-dialog"
              className="bg-surface rounded-2xl border border-border p-6 w-full max-w-lg shadow-xl flex flex-col gap-4 max-h-[85vh] overflow-y-auto"
            >
              {/* 标题栏 */}
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-base text-foreground flex items-center gap-2">
                  <Sparkles size={18} className="text-amber-700 dark:text-amber-400" />
                  <span>{lang === 'zh' ? '极速投票配置' : 'Quick Poll Setup'}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setIsPollDialogOpen(false)}
                  className="p-1.5 rounded-lg text-muted hover:bg-surface-secondary transition-colors cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              {/* ── 预设题库区 ── */}
              {presetPolls.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-muted">
                    <BookOpen size={13} />
                    <span>
                      {lang === 'zh'
                        ? `本课已保存题目 (${presetPolls.length})`
                        : `Saved Presets (${presetPolls.length})`}
                    </span>
                  </div>
                  <div className="flex flex-col gap-1.5 max-h-40 overflow-y-auto pr-1">
                    {presetPolls.map((preset) => (
                      <div
                        key={preset.id}
                        className="flex items-center gap-2 p-2 rounded-lg border border-border/60 bg-surface-secondary/50 hover:bg-surface-secondary transition-colors group"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium text-foreground truncate">{preset.title}</div>
                          <div className="text-xs text-muted flex items-center gap-1.5 mt-0.5">
                            <span className="px-1.5 py-0.5 rounded bg-surface-secondary border border-border text-[11px] font-bold">
                              {preset.questionType === 'TF'
                                ? '判断'
                                : preset.questionType === 'ABCD'
                                  ? 'ABCD'
                                  : '自定义'}
                            </span>
                            <span className="truncate">{preset.options.join(' / ')}</span>
                            {preset.correctOption && (
                              <span className="flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400">
                                <Star size={10} className="fill-current" />
                                {preset.correctOption}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => loadPresetToEditor(preset)}
                            className="p-1.5 rounded-md hover:bg-primary-theme/10 text-primary-ink transition-colors cursor-pointer"
                            title={lang === 'zh' ? '引入到编辑器' : 'Load to editor'}
                          >
                            <ArrowDownToLine size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleStartQuickPoll(
                                preset.title,
                                preset.questionType,
                                preset.options,
                                preset.correctOption,
                              )
                            }
                            className="p-1.5 rounded-md hover:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 transition-colors cursor-pointer"
                            title={lang === 'zh' ? '直接发送' : 'Send now'}
                          >
                            <Rocket size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeletePreset(preset.id)}
                            className="p-1.5 rounded-md hover:bg-red-500/10 text-red-600 dark:text-red-400 transition-colors cursor-pointer"
                            title={lang === 'zh' ? '删除' : 'Delete'}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {isLoadingPresets && (
                <div className="text-xs text-muted text-center py-2">
                  {lang === 'zh' ? '加载预设题库...' : 'Loading presets...'}
                </div>
              )}

              {/* ── 分割线 ── */}
              {presetPolls.length > 0 && <div className="border-t border-border/60" />}

              {/* ── 题干输入 ── */}
              <div className="flex flex-col gap-1.5">
                <label className="font-semibold text-muted text-xs">
                  {lang === 'zh' ? '投票标题 / 题干' : 'Poll Title / Question'}
                </label>
                <input
                  type="text"
                  value={pollTitle}
                  onChange={(e) => setPollTitle(e.target.value)}
                  placeholder={lang === 'zh' ? '例：下列哪个选项正确？' : 'e.g. Which is correct?'}
                  className="w-full px-3 py-2 bg-surface-secondary border border-border rounded-lg text-foreground text-sm focus:outline-hidden focus:ring-2 focus:ring-primary-theme"
                />
              </div>

              {/* ── 题型选择（三列） ── */}
              <div className="flex flex-col gap-1.5">
                <label className="font-semibold text-muted text-xs">
                  {lang === 'zh' ? '题型选择' : 'Question Type'}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { key: 'ABCD' as const, label: 'ABCD 四选一' },
                    { key: 'TF' as const, label: '正确 / 错误' },
                    { key: 'CUSTOM' as const, label: '自定义选项' },
                  ].map(({ key, label }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handlePollTypeChange(key)}
                      className={`p-2 rounded-lg border font-bold text-center text-xs transition-colors cursor-pointer ${
                        pollType === key
                          ? 'border-primary-theme bg-primary-theme/10 text-primary-ink'
                          : 'border-border bg-surface-secondary text-muted'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* ── 选项编辑区 ── */}
              <div className="flex flex-col gap-1.5">
                <label className="font-semibold text-muted text-xs">
                  {lang === 'zh' ? '选项列表' : 'Options'}{' '}
                  {pollCorrectOption && (
                    <span className="text-emerald-700 dark:text-emerald-400 ml-1">
                      ✓ {lang === 'zh' ? '参考答案' : 'Answer'}: {pollCorrectOption}
                    </span>
                  )}
                </label>
                <div className="flex flex-col gap-1.5">
                  {pollOptions.map((opt, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPollCorrectOption(pollCorrectOption === opt ? '' : opt)}
                        className={`p-1.5 rounded-md transition-colors cursor-pointer shrink-0 ${
                          pollCorrectOption === opt
                            ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10'
                            : 'text-subtle hover:text-emerald-700 dark:hover:text-emerald-400'
                        }`}
                        title={lang === 'zh' ? '设为参考答案' : 'Set as correct'}
                      >
                        <Star size={14} className={pollCorrectOption === opt ? 'fill-current' : ''} />
                      </button>
                      <input
                        type="text"
                        value={opt}
                        onChange={(e) => {
                          const next = [...pollOptions];
                          next[idx] = e.target.value;
                          setPollOptions(next);
                          if (pollType !== 'CUSTOM') setPollType('CUSTOM');
                        }}
                        className="flex-1 px-3 py-1.5 bg-surface-secondary border border-border rounded-lg text-foreground text-sm focus:outline-hidden focus:ring-2 focus:ring-primary-theme"
                      />
                      {pollOptions.length > 2 && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = pollOptions.filter((_, i) => i !== idx);
                            setPollOptions(next);
                            if (pollCorrectOption === opt) setPollCorrectOption('');
                            if (pollType !== 'CUSTOM') setPollType('CUSTOM');
                          }}
                          className="p-1.5 rounded-md text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                {pollOptions.length < 8 && (
                  <button
                    type="button"
                    onClick={() => {
                      setPollOptions([...pollOptions, `选项${pollOptions.length + 1}`]);
                      if (pollType !== 'CUSTOM') setPollType('CUSTOM');
                    }}
                    className="flex items-center gap-1.5 text-xs text-primary-ink hover:text-primary-ink-hover font-semibold mt-1 cursor-pointer"
                  >
                    <Plus size={13} />
                    {lang === 'zh' ? '添加选项' : 'Add Option'}{' '}
                    <span className="text-muted font-normal">({pollOptions.length}/8)</span>
                  </button>
                )}
              </div>

              {/* ── 操作栏 ── */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60">
                <button
                  type="button"
                  onClick={handleSavePreset}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold text-muted hover:bg-surface-secondary border border-border/60 transition-colors cursor-pointer"
                >
                  <Save size={14} />
                  {lang === 'zh' ? '保存到本课程' : 'Save to Lesson'}
                </button>
                <button
                  type="button"
                  onClick={() => handleStartQuickPoll()}
                  className="flex items-center gap-1.5 px-4 py-2 bg-primary-solid text-white font-bold rounded-lg hover:bg-primary-solid-hover transition-colors cursor-pointer"
                >
                  <Rocket size={14} />
                  {lang === 'zh' ? '立即发布' : 'Launch'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 全景学情简报弹窗 */}
        {showSummaryModal && panoramicSummary && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-surface rounded-3xl border border-border p-8 w-full max-w-2xl shadow-2xl flex flex-col gap-6 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-border/80 pb-4">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-primary-theme/10 text-primary-ink rounded-2xl">
                    <FileBarChart2 size={28} />
                  </div>
                  <div>
                    <h3 className="text-xl font-black text-foreground">
                      {lang === 'zh' ? '全景课堂学情简报' : 'Panoramic Classroom Report'}
                    </h3>
                    <p className="text-xs text-muted">
                      {lang === 'zh'
                        ? `授课时长: ${panoramicSummary.session?.durationMin || 0} 分钟`
                        : 'Session Summary'}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setShowSummaryModal(false)}
                  className="p-2 text-muted hover:text-foreground rounded-lg cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div className="p-4 bg-surface-secondary rounded-2xl border border-border/80 flex flex-col items-center text-center">
                  <span className="text-xs font-bold text-muted mb-1">
                    {lang === 'zh' ? '随堂测验正确率' : 'Quiz Accuracy'}
                  </span>
                  <span className="text-2xl font-bold text-emerald-700 dark:text-emerald-400 font-mono">
                    {panoramicSummary.metrics?.quizAccuracy || 0}%
                  </span>
                  <span className="text-xs text-muted mt-1">{panoramicSummary.metrics?.quizCount || 0} 题次提交</span>
                </div>

                <div className="p-4 bg-surface-secondary rounded-2xl border border-border/80 flex flex-col items-center text-center">
                  <span className="text-xs font-bold text-muted mb-1">
                    {lang === 'zh' ? '课堂互动参与人次' : 'Poll Interactions'}
                  </span>
                  <span className="text-2xl font-bold text-amber-700 dark:text-amber-400 font-mono">
                    {panoramicSummary.metrics?.pollVotesTotal || 0}
                  </span>
                  <span className="text-xs text-muted mt-1">口播投票互动</span>
                </div>

                <div className="p-4 bg-surface-secondary rounded-2xl border border-border/80 flex flex-col items-center text-center">
                  <span className="text-xs font-bold text-muted mb-1">
                    {lang === 'zh' ? '结课通票综合评分' : 'Exit Ticket Rating'}
                  </span>
                  {/* v0.6.1 数据真实性：无提交显示「—」，不再回退假 5.0 */}
                  <span className="text-2xl font-bold text-indigo-500 font-mono">
                    {panoramicSummary.metrics?.exitTicketsAvgRating != null
                      ? `${panoramicSummary.metrics.exitTicketsAvgRating} ★`
                      : '—'}
                  </span>
                  <span className="text-xs text-muted mt-1">
                    {panoramicSummary.metrics?.exitTicketsCount || 0} 人提交
                  </span>
                </div>
              </div>

              {/* 困惑知识点词云列表 */}
              {panoramicSummary.metrics?.topPuzzledConcepts?.length > 0 && (
                <div className="p-4 bg-amber-500/5 rounded-2xl border border-amber-500/20 flex flex-col gap-2">
                  <span className="text-xs font-bold text-amber-600 dark:text-amber-400">
                    {lang === 'zh' ? '📌 需重点讲评或个别辅导的困惑点 (来自结课通票)' : 'Top Puzzled Concepts'}
                  </span>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {panoramicSummary.metrics.topPuzzledConcepts.map((concept: string, idx: number) => (
                      <span
                        key={idx}
                        className="px-3 py-1 bg-amber-500/10 text-amber-700 dark:text-amber-300 font-medium rounded-lg text-xs border border-amber-500/30"
                      >
                        {concept}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  onClick={() => setShowSummaryModal(false)}
                  className="px-6 py-2.5 bg-primary-solid text-white font-bold rounded-xl hover:bg-primary-solid-hover transition-colors cursor-pointer"
                >
                  {lang === 'zh' ? '完成归档' : 'Done'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
