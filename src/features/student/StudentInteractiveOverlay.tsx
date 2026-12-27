import React, { useState, useEffect, useRef } from 'react';
import {
  Bell,
  Sparkles,
  TrendingUp,
  CheckCircle2,
  HelpCircle,
  Zap,
  Star,
  X,
  ClipboardList,
  Clock,
  Play,
} from 'lucide-react';
import { StudentCountdownBanner } from './StudentCountdownBanner';
import { SurveyActivityCard } from './xuean/activities/SurveyActivityCard';
import { FormActivityCard } from './xuean/activities/FormActivityCard';
import { DiscussionActivityCard } from './xuean/activities/DiscussionActivityCard';
import { ExtensionPointRenderer } from '../../plugin-host/extension-point-renderer';
import { AdaptiveExitTicketModal } from '../classroom/exit-ticket/AdaptiveExitTicketModal';
import { AnswerHost } from '../answer/AnswerHost';
import { useAnswerHostEnabled } from '../answer/useAnswerChannelFlags';
import { getOptionalSocket } from '../../services/socket-service';
import {
  ClassroomSyncChannel,
  CLASSROOM_SYNC_CHANNEL_NAME,
  type ShowcaseDiffBroadcastWork,
} from '../../services/classroom-sync-channel';
import { assessmentApi, type StudentAttemptPayload, type StudentResultPayload } from '../assessment/api';
import { AssessmentRunner, ResultView } from '../assessment/student/StudentAssessmentsView';

/** 课堂活动运行实例的学生视角定位信息（Issue IL1C2T）。 */
interface ActiveActivityRunState {
  runId: string;
  activityId: string;
  activityTitle: string;
  /** 活动类型（survey / discussion / form / assessment），决定浮层里渲染哪种卡。 */
  activityType?: string;
  endsAt?: number | null;
  expired?: boolean;
  participants?: number;
}

interface RunActivityPayload {
  id: string;
  title: string;
  type?: string;
  config_json?: string | null;
}

interface RunProgressPayload {
  status: string;
  submission_json?: string | null;
}

export interface StudentInteractiveOverlayProps {
  lessonId: string | null;
  studentId?: string;
  studentName?: string;
  classId?: string;
  lang?: 'zh' | 'en';
  /**
   * 全班专注锁定（full 模式）期间为 true：本浮层内的学生自服务组件
   * （插件浮层、节奏信号条）全部转为只读，避免「白板锁了、浮层还能点」。
   * 答题锁定（navigation 模式）时为 false —— 那时学生需要继续作答。
   */
  interactionLocked?: boolean;
  /** 通票提交后点「完成」的宿主回调：由宿主负责解锁当前课节并回到 dashboard。 */
  onExitTicketComplete?: () => void | Promise<void>;
}

export function StudentInteractiveOverlay({
  lessonId,
  studentId, // v0.6.1 数据真实性：无真实学号时不兜底假 id（假 id 会让真赢家在轮询中被翻成 MISSED）
  studentName = '我',
  classId,
  lang = 'zh',
  interactionLocked = false,
  onExitTicketComplete,
}: StudentInteractiveOverlayProps) {
  const [activePoll, setActivePoll] = useState<any>(null);
  // AnswerHost 双闸（VITE_ANSWER_HOST + answerChannel.read=unified）；默认 false = 旧 UI。
  const answerHostEnabled = useAnswerHostEnabled();
  const [activeBuzzer, setActiveBuzzer] = useState<any>(null);
  const [stage, setStage] = useState<string>('IN_CLASS_TEACHING');
  /** 课堂活动运行实例（Issue IL1C2T）：教师从 Cockpit 发起后学生端即时弹出作答卡。 */
  const [activeActivityRun, setActiveActivityRun] = useState<ActiveActivityRunState | null>(null);
  const [runActivity, setRunActivity] = useState<RunActivityPayload | null>(null);
  const [runProgress, setRunProgress] = useState<RunProgressPayload | null>(null);

  // 教学环节与分环节节奏晴雨表状态
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const [segmentTitles, setSegmentTitles] = useState<Record<string, string>>({});
  const [currentPacingSignal, setCurrentPacingSignal] = useState<'TOO_FAST' | 'SLOW' | 'CONFUSED' | 'CLEAR' | null>(
    null,
  );

  // 作答与抢答状态
  const [selectedPollOption, setSelectedPollOption] = useState<string | null>(null);
  const [pollSubmitted, setPollSubmitted] = useState(false);
  const [buzzStatus, setBuzzStatus] = useState<'IDLE' | 'BUZZED' | 'WINNER' | 'MISSED'>('IDLE');
  /** 学生主动关闭弹窗后记录的 buzzerId：用于「同一轮不反复弹出，新一轮自动重开」 */
  const [dismissedBuzzerId, setDismissedBuzzerId] = useState<string | null>(null);
  const [pacingFeedback, setPacingFeedback] = useState<string | null>(null);
  /**
   * 底部节奏信号条默认折叠成一个小浮标（环节名 + 展开按钮），
   * 减少遮挡课件/白板内容；展开后才显示四个节奏信号按钮（Issue IL67I4）。
   */
  const [pacingBarOpen, setPacingBarOpen] = useState(false);
  const [isExitTicketOpen, setIsExitTicketOpen] = useState(false);
  const [exitTicketSubmitted, setExitTicketSubmitted] = useState(false);
  const [exitTicketCoreQuestion, setExitTicketCoreQuestion] = useState<any>(null);
  const [exitTicketChallengeQuestion, setExitTicketChallengeQuestion] = useState<any>(null);
  const [rating, setRating] = useState(5);
  const [puzzledConcept, setPuzzledConcept] = useState('');
  const [feedbackNotes, setFeedbackNotes] = useState('');

  // 课内即时测评状态
  const [classroomAssessment, setClassroomAssessment] = useState<{
    assignmentId: string;
    title: string;
    kind: string;
    durationSec: number | null;
    totalItems: number;
    maxScore: number;
  } | null>(null);
  const [assessmentModalState, setAssessmentModalState] = useState<'closed' | 'prompt' | 'answering' | 'result'>(
    'closed',
  );
  const [assessmentPayload, setAssessmentPayload] = useState<StudentAttemptPayload | null>(null);
  const [assessmentResult, setAssessmentResult] = useState<StudentResultPayload | null>(null);
  const [assessmentLoading, setAssessmentLoading] = useState(false);
  const [assessmentError, setAssessmentError] = useState<string | null>(null);
  const [macroNotification, setMacroNotification] = useState<{ title?: string; message: string } | null>(null);
  const [syncedDiffView, setSyncedDiffView] = useState<{
    layout: 'dual' | 'triple' | 'quad';
    works: ShowcaseDiffBroadcastWork[];
    anonymous?: boolean;
  } | null>(null);

  const buzzerArmedTimeRef = useRef<number>(Date.now());
  /**
   * 本轮抢答已裁决的结果（按 buzzerId 记忆）。
   * 作用：一旦判定为 WINNER/MISSED 就不再被后续轮询改写，
   * 避免本地 studentId 与服务端会话 ID 不一致时在两个结果间来回跳变。
   */
  const buzzOutcomeRef = useRef<{ buzzerId: string; status: 'WINNER' | 'MISSED' } | null>(null);
  /**
   * 轮询请求序号（单调递增）+ 本次抢答时的水位线。
   * 用于识别「在途轮询返回的过期快照」：抢答提交瞬间会记下当时已发出的请求水位，
   * 凡是序号 ≤ 水位的响应都诞生于抢答之前，它带回的 READY 只是旧状态，
   * 绝不能据此把已判定的结果复位掉。
   *
   * 用序号而非时间戳：同一毫秒内发出的请求与抢答，用 Date.now() 无法区分先后。
   */
  const pollSeqRef = useRef(0);
  const buzzPollSeqRef = useRef(0);
  /**
   * 轮询状态镜像：只供「是否为新的一轮」做比较，不参与渲染。
   * 必须用 ref 而非 state —— 服务端每次轮询都返回全新对象，若把 activePoll /
   * activeBuzzer 放进 effect 依赖，会形成
   * 「轮询 → 写入新对象 → 依赖变化 → effect 重建并立即再次轮询」的自激循环，
   * 2.5s 节流被完全绕过，学生端会以 CPU 速度持续打接口。
   */
  const activePollRef = useRef<any>(null);
  const activeBuzzerRef = useRef<any>(null);
  const activeRunRef = useRef<ActiveActivityRunState | null>(null);
  const exitTicketSubmittedRef = useRef(false);
  const lastPacingClickRef = useRef<number>(0);

  // 轮询活跃互动与阶段
  useEffect(() => {
    if (!lessonId) return;

    let mounted = true;
    const loadRunActivity = async (activityId: string) => {
      const localId = activityId.startsWith('xuean:') ? activityId.slice('xuean:'.length) : activityId;
      try {
        const res = await fetch(`/api/lessons/${encodeURIComponent(lessonId!)}/xuean`);
        if (!res.ok || !mounted) return;
        const json = (await res.json()) as {
          activities?: RunActivityPayload[];
          progressByActivity?: Record<string, RunProgressPayload>;
        };
        const activity = (json.activities || []).find((item) => item?.id === localId) ?? null;
        if (!mounted) return;
        setRunActivity(activity);
        setRunProgress(activity ? (json.progressByActivity?.[localId] ?? null) : null);
      } catch {
        // 静默失败：下一轮轮询会重试
      }
    };
    const pollClassroomState = async () => {
      // 本次请求的序号（响应到达时据此判断快照是否诞生于抢答之前）
      const mySeq = ++pollSeqRef.current;
      try {
        const res = await fetch(`/api/classroom/sessions/${lessonId}`);
        if (res.ok && mounted) {
          const json = await res.json();
          if (json.hasActiveSession) {
            setStage(json.stage);
            if (json.session?.current_segment_id) {
              setActiveSegmentId(json.session.current_segment_id);
            }

            // 如果处于结课通票阶段且尚未提交，打开通票模态框
            if (json.stage === 'WRAP_UP_EXIT_TICKET' && !exitTicketSubmittedRef.current) {
              setIsExitTicketOpen(true);
            }

            if (json.exitTicketCoreQuestion !== undefined) {
              setExitTicketCoreQuestion(json.exitTicketCoreQuestion);
            }
            if (json.exitTicketChallengeQuestion !== undefined) {
              setExitTicketChallengeQuestion(json.exitTicketChallengeQuestion);
            }

            // 同步限时任务倒计时
            if (json.activeCountdown) {
              try {
                window.dispatchEvent(new CustomEvent('openlearn:countdown:updated', { detail: json.activeCountdown }));
              } catch (_) {}
            }

            // 同步投票
            if (json.activePoll && (!activePollRef.current || activePollRef.current.id !== json.activePoll.id)) {
              activePollRef.current = json.activePoll;
              setActivePoll(json.activePoll);
              setSelectedPollOption(null);
              setPollSubmitted(false);
            } else if (!json.activePoll && activePollRef.current) {
              activePollRef.current = null;
              setActivePoll(null);
            }

            // 同步抢答器
            const prevBuzzer = activeBuzzerRef.current;
            if (json.activeBuzzer) {
              const isNewBuzzer = !prevBuzzer || prevBuzzer.id !== json.activeBuzzer.id;
              if (isNewBuzzer) {
                // 教师开启新一轮：武装抢答，允许弹窗再次出现
                activeBuzzerRef.current = json.activeBuzzer;
                setActiveBuzzer(json.activeBuzzer);
                setBuzzStatus('IDLE');
                setDismissedBuzzerId(null);
                buzzOutcomeRef.current = null;
                buzzerArmedTimeRef.current = Date.now();
              } else if (json.activeBuzzer.status === 'LOCKED') {
                // 本轮已出结果：结果一经判定即锁定，不被后续轮询翻转
                const outcome = buzzOutcomeRef.current;
                const decided =
                  outcome && outcome.buzzerId === json.activeBuzzer.id
                    ? outcome.status
                    : !studentId
                      ? // v0.6.1 数据真实性：无真实学号时跳过客户端赢家判定 ——
                        // student_demo 兜底已移除，假 id 恒不等会让真赢家被翻成 MISSED
                        'MISSED'
                      : json.activeBuzzer.winner_student_id === studentId
                        ? 'WINNER'
                        : 'MISSED';
                buzzOutcomeRef.current = { buzzerId: json.activeBuzzer.id, status: decided };
                activeBuzzerRef.current = json.activeBuzzer;
                setBuzzStatus(decided);
                setActiveBuzzer(json.activeBuzzer);
              } else if (json.activeBuzzer.status === 'READY') {
                // 「READY」有两种来源，必须区分：
                //  a) 教师重置了同一轮（buzzOutcomeRef 里已有本轮结果）→ 复位，允许再抢；
                //  b) 本次请求是在抢答之前发出的在途快照（DB 尚未提交 / 响应竞态）→ 必须忽略，
                //     否则会把刚判定出的 WINNER/MISSED 冲回 IDLE，学生看到按钮反复闪回。
                const isStaleSnapshot = mySeq <= buzzPollSeqRef.current;
                if (!isStaleSnapshot && buzzOutcomeRef.current?.buzzerId === json.activeBuzzer.id) {
                  buzzOutcomeRef.current = null;
                  activeBuzzerRef.current = json.activeBuzzer;
                  setBuzzStatus('IDLE');
                  setActiveBuzzer(json.activeBuzzer);
                  setDismissedBuzzerId(null);
                  buzzerArmedTimeRef.current = Date.now();
                }
              }
            } else if (prevBuzzer) {
              activeBuzzerRef.current = null;
              setActiveBuzzer(null);
              setBuzzStatus('IDLE');
              buzzOutcomeRef.current = null;
            }
          }

          // 同步课堂活动运行实例（Issue IL1C2T）。
          // 只在 runId 或过期状态真正变化时写 state，避免 2.5s 轮询造成无意义重渲染。
          const run = json.activeActivityRun ?? null;
          const prevRun = activeRunRef.current;
          if (run) {
            const isNewRun = !prevRun || prevRun.runId !== run.runId;
            if (isNewRun) {
              activeRunRef.current = run;
              setActiveActivityRun(run);
              void loadRunActivity(run.activityId);
            } else if (Boolean(prevRun.expired) !== Boolean(run.expired)) {
              activeRunRef.current = run;
              setActiveActivityRun(run);
            }
          } else if (prevRun) {
            activeRunRef.current = null;
            setActiveActivityRun(null);
            setRunActivity(null);
            setRunProgress(null);
          }
        }
      } catch (e) {
        // silent
      }
    };

    pollClassroomState();
    const timer = setInterval(pollClassroomState, 2500);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
    // 仅依赖真正需要重建轮询的值。activePoll / activeBuzzer / exitTicketSubmitted
    // 一律通过上面的 ref 读取：把它们放进依赖会导致自激轮询（见 activeBuzzerRef 注释）。
  }, [lessonId, studentId]);

  // 监听教师广播的教学环节切换与随堂测评发起
  useEffect(() => {
    const socket = getOptionalSocket();
    if (!socket || !lessonId) return;

    const handleSegmentChanged = (data: any) => {
      if (data?.lessonId === lessonId && data?.activeSegmentId) {
        setActiveSegmentId(data.activeSegmentId);
      }
    };

    const handleAssessmentStarted = (data: any) => {
      if (data?.lessonId === lessonId && data?.assignmentId) {
        setClassroomAssessment({
          assignmentId: data.assignmentId,
          title: data.title || (lang === 'zh' ? '随堂测评' : 'Classroom Assessment'),
          kind: data.kind || 'quiz',
          durationSec: data.durationSec ?? null,
          totalItems: data.totalItems ?? 0,
          maxScore: data.maxScore ?? 0,
        });
        setAssessmentModalState('prompt');
      }
    };

    socket.on('student-active-segment-changed', handleSegmentChanged);
    socket.on('classroom:assessment_started', handleAssessmentStarted);
    return () => {
      if (typeof socket.off === 'function') {
        socket.off('student-active-segment-changed', handleSegmentChanged);
        socket.off('classroom:assessment_started', handleAssessmentStarted);
      }
    };
  }, [lessonId, lang]);

  // 订阅教师端多屏对比投屏与课堂宏指令广播
  useEffect(() => {
    if (!lessonId) return;
    const channel = new ClassroomSyncChannel(CLASSROOM_SYNC_CHANNEL_NAME, lessonId, classId);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = channel.onMessage((msg) => {
      if (msg.type === 'TEACHER_MACRO_NOTIFICATION') {
        if (msg.payload.lessonId && msg.payload.lessonId !== lessonId) return;
        setMacroNotification({ title: msg.payload.title, message: msg.payload.message });
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => setMacroNotification(null), 8000);
      } else if (msg.type === 'TEACHER_SHOWCASE_DIFF_SYNC') {
        if (msg.payload.lessonId && msg.payload.lessonId !== lessonId) return;
        const works = Array.isArray(msg.payload.works) ? msg.payload.works : [];
        if (works.length > 0) {
          setSyncedDiffView({
            layout: msg.payload.layout,
            works,
            anonymous: msg.payload.anonymous,
          });
        }
      }
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
      channel.destroy();
    };
  }, [lessonId, classId]);

  const startClassroomAssessmentAttempt = async () => {
    if (!classroomAssessment) return;
    setAssessmentLoading(true);
    setAssessmentError(null);
    try {
      const payload = await assessmentApi.startAttempt(classroomAssessment.assignmentId);
      setAssessmentPayload(payload);
      setAssessmentModalState('answering');
    } catch (err: any) {
      setAssessmentError(err?.message || String(err));
    } finally {
      setAssessmentLoading(false);
    }
  };

  // 加载当前课节的大纲环节名称字典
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

  // 当环节变化或初次挂载时，查询当前学生在当前环节的反馈状态
  useEffect(() => {
    if (!lessonId) return;
    const seg = activeSegmentId || 'default';
    fetch(`/api/classroom/sessions/${lessonId}/pacing-summary?segmentId=${encodeURIComponent(seg)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.success) {
          setCurrentPacingSignal(data.mySignal || null);
        }
      })
      .catch(() => {});
  }, [lessonId, activeSegmentId]);

  if (!lessonId) return null;

  // 发送、切换或取消节奏信号（按当前环节去重，前台 300ms 快速点击节流防抖）
  const sendPacingSignal = async (signalType: 'TOO_FAST' | 'SLOW' | 'CONFUSED' | 'CLEAR') => {
    const now = Date.now();
    if (now - lastPacingClickRef.current < 300) {
      return;
    }
    lastPacingClickRef.current = now;
    try {
      const isToggleCancel = currentPacingSignal === signalType;
      const res = await fetch(`/api/classroom/sessions/${lessonId}/pacing`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signal: isToggleCancel ? null : signalType,
          action: isToggleCancel ? 'cancel' : undefined,
          toggle: true,
          segmentId: activeSegmentId || 'default',
        }),
      });
      if (res.ok) {
        const json = await res.json();
        setCurrentPacingSignal(json.currentSignal ?? null);
        if (json.currentSignal) {
          setPacingFeedback(
            signalType === 'TOO_FAST'
              ? lang === 'zh'
                ? '已反馈: 🐇 讲太快'
                : 'Pacing: Too Fast'
              : signalType === 'SLOW'
                ? lang === 'zh'
                  ? '已反馈: 🐢 讲太慢'
                  : 'Pacing: Too Slow'
                : signalType === 'CONFUSED'
                  ? lang === 'zh'
                    ? '已反馈: ❓ 有疑问'
                    : 'Pacing: Confused'
                  : lang === 'zh'
                    ? '已反馈: 💡 听懂了'
                    : 'Pacing: Clear',
          );
        } else {
          setPacingFeedback(lang === 'zh' ? '已取消反馈' : 'Feedback cleared');
        }
        setTimeout(() => setPacingFeedback(null), 2500);
      }
    } catch (e) {
      // silent
    }
  };

  // 提交单选投票
  const submitPollVote = async (option: string) => {
    if (!activePoll || pollSubmitted) return;
    try {
      setSelectedPollOption(option);
      setPollSubmitted(true);
      await fetch(`/api/classroom/sessions/${lessonId}/quick-poll/${activePoll.id}/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          option,
        }),
      });
    } catch (e) {
      // silent
    }
  };

  // 抢答点击
  const handleBuzzIn = async () => {
    if (!activeBuzzer || activeBuzzer.status !== 'READY' || buzzStatus !== 'IDLE') return;

    const responseTimeMs = Date.now() - buzzerArmedTimeRef.current;
    // 记下抢答时已发出的轮询水位：这些在途响应的状态快照诞生于抢答之前，须被忽略
    buzzPollSeqRef.current = pollSeqRef.current;
    setBuzzStatus('BUZZED');

    try {
      const res = await fetch(`/api/classroom/sessions/${lessonId}/buzzer/${activeBuzzer.id}/buzz`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName,
          responseTimeMs,
        }),
      });

      if (res.ok) {
        const json = await res.json();
        // 服务端契约：命中先到先得时返回 won=true；已被别人抢先则返回 won=false + winner 信息
        const won = json.won ?? json.winner === true;
        const next: 'WINNER' | 'MISSED' = won ? 'WINNER' : 'MISSED';
        buzzOutcomeRef.current = { buzzerId: activeBuzzer.id, status: next };
        setBuzzStatus(next);

        // 未抢到时立刻把获胜者信息写回，避免要等下一次 2.5s 轮询才显示姓名
        if (!won && json.winner) {
          const lockedBuzzer = {
            ...activeBuzzer,
            status: 'LOCKED' as const,
            winner_student_id: json.winner.studentId ?? null,
            winner_student_name: json.winner.studentName ?? null,
            winner_response_time_ms: json.winner.responseTimeMs ?? null,
          };
          activeBuzzerRef.current = lockedBuzzer;
          setActiveBuzzer(lockedBuzzer);
        }
      } else {
        // 提交失败（如网络/鉴权）：回退到待抢答，允许学生重试
        setBuzzStatus('IDLE');
      }
    } catch (e) {
      // 请求异常同样回退，避免停在无内容的「BUZZED」空壳界面
      setBuzzStatus('IDLE');
    }
  };

  // 提交结课通票
  const submitExitTicket = async () => {
    try {
      await fetch(`/api/classroom/sessions/${lessonId}/exit-ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rating,
          puzzledConcept,
          feedback: feedbackNotes,
        }),
      });
      exitTicketSubmittedRef.current = true;
      setExitTicketSubmitted(true);
      setIsExitTicketOpen(false);
    } catch (e) {
      // silent
    }
  };

  return (
    <>
      {/* 课堂倒计时横幅（与教师端实时同步） */}
      <StudentCountdownBanner lessonId={lessonId} lang={lang} />

      {/* 教师课堂宏指令广播横幅 */}
      {macroNotification && (
        <div
          data-testid="student-macro-notification-banner"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-[75] max-w-lg w-[calc(100%-2rem)] bg-indigo-600 text-white px-4 py-2.5 rounded-2xl shadow-xl border border-indigo-400/50 flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2 duration-200"
          role="status"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Bell size={16} className="shrink-0 text-amber-200" />
            <div className="min-w-0">
              {macroNotification.title && (
                <div className="text-[11px] font-bold text-indigo-100 truncate">{macroNotification.title}</div>
              )}
              <div className="text-xs font-extrabold truncate">{macroNotification.message}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMacroNotification(null)}
            className="p-1 rounded-lg hover:bg-white/20 text-white/80 hover:text-white cursor-pointer shrink-0"
            aria-label={lang === 'zh' ? '关闭广播提示' : 'Dismiss notification'}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* 教师下发的多屏作答对比投屏只读视窗 */}
      {syncedDiffView && (
        <div
          data-testid="student-synced-diff-modal"
          className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={lang === 'zh' ? '教师推送的作业对比展示' : 'Teacher Broadcasted Showcase Diff'}
        >
          <div className="bg-surface border border-theme rounded-2xl shadow-2xl max-w-5xl w-full max-h-[85vh] flex flex-col overflow-hidden text-main">
            <div className="px-4 py-3 border-b border-theme bg-surface-secondary flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles size={16} className="text-purple-500" />
                <span className="text-sm font-black">
                  {lang === 'zh' ? '教师大屏同屏对比讲评' : 'Live Teacher Showcase Comparison'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSyncedDiffView(null)}
                className="p-1.5 rounded-lg hover:bg-surface text-muted hover:text-main cursor-pointer"
                aria-label={lang === 'zh' ? '关闭对比视窗' : 'Close comparison view'}
              >
                <X size={16} />
              </button>
            </div>
            <div
              className={`p-4 overflow-y-auto grid gap-3 ${
                syncedDiffView.works.length <= 2 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1 md:grid-cols-2'
              }`}
            >
              {syncedDiffView.works.map((w, idx) => (
                <div key={w.studentId} className="border border-theme rounded-xl p-3 bg-surface-secondary/40 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-main">
                      {syncedDiffView.anonymous
                        ? `${lang === 'zh' ? '作答方案' : 'Solution'} ${String.fromCharCode(65 + idx)}`
                        : w.studentName}
                    </span>
                    {typeof w.accuracyScore === 'number' && (
                      <span className="text-[11px] font-mono font-bold text-primary-ink px-2 py-0.5 rounded-full bg-primary-theme/10">
                        {w.accuracyScore} pts
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-bold text-muted">{w.title}</div>
                  <pre className="text-xs whitespace-pre-wrap break-words bg-surface p-2.5 rounded-lg border border-theme/70 max-h-60 overflow-y-auto font-mono">
                    {w.content}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 课中插件浮层槽位：插件可在此渲染随堂答题等模态弹窗
          （学生上课中被锁定在课节视图，仪表盘的 student.view 槽位不可见） */}
      <ExtensionPointRenderer
        slot="student.classroom.overlay"
        slotProps={{ studentId, studentName, lessonId, classId }}
        locked={interactionLocked}
      />

      {/* 考试模式全屏视图（v5.1 休眠槽位接线）：插件全屏接管（锁定退出 + 倒计时），
          由插件组件自行决定渲染时机（仅考试模式的卷激活时） */}
      <ExtensionPointRenderer slot="student.fullscreen" slotProps={{ studentId, studentName, lessonId }} />

      {/* 悬浮学习节奏信号条 (底部浮动) */}
      <aside
        aria-label={lang === 'zh' ? '课堂互动工具栏' : 'Classroom interaction toolbar'}
        className="fixed bottom-6 right-6 z-40 flex items-center gap-2.5 bg-surface/95 backdrop-blur-md border border-theme p-2 rounded-2xl shadow-2xl transition-all"
      >
        {/* 教学环节标签指示 */}
        <div className="flex items-center gap-1.5 px-2 py-1 bg-surface-secondary/70 rounded-xl border border-theme text-2xs font-bold text-muted">
          <span className="w-1.5 h-1.5 rounded-full bg-primary-theme animate-pulse" />
          <span className="truncate max-w-[120px]">
            {activeSegmentId && segmentTitles[activeSegmentId]
              ? segmentTitles[activeSegmentId]
              : lang === 'zh'
                ? '当前环节'
                : 'Current Segment'}
          </span>
        </div>

        {pacingFeedback && (
          <span className="text-2xs font-bold text-primary-ink px-1.5 py-0.5 animate-fade-in whitespace-nowrap">
            {pacingFeedback}
          </span>
        )}

        {/* 折叠态只保留「我已反馈什么」，避免四个按钮常驻遮挡内容 */}
        {currentPacingSignal && !pacingBarOpen && (
          <span
            data-testid="student-pacing-current"
            className="px-2 py-1 rounded-xl bg-primary-theme/10 text-primary-ink text-2xs font-bold whitespace-nowrap"
          >
            {currentPacingSignal === 'CLEAR'
              ? lang === 'zh'
                ? '💡 听懂了'
                : '💡 Clear'
              : currentPacingSignal === 'CONFUSED'
                ? lang === 'zh'
                  ? '❓ 有疑问'
                  : '❓ Confused'
                : currentPacingSignal === 'TOO_FAST'
                  ? lang === 'zh'
                    ? '🐇 讲太快'
                    : '🐇 Too fast'
                  : lang === 'zh'
                    ? '🐢 讲太慢'
                    : '🐢 Too slow'}
          </span>
        )}

        {/* 专注锁定期间：节奏信号条只做状态展示，学生不能再发信号 */}
        {interactionLocked && (
          <span
            data-testid="student-overlay-lock-chip"
            className="px-2 py-1 rounded-xl bg-slate-900/70 text-white text-2xs font-bold whitespace-nowrap"
            title={
              lang === 'zh'
                ? '老师已开启全班专注锁定，互动组件已暂停'
                : 'Classroom focus lock is on — interactions are paused'
            }
          >
            🔒 {lang === 'zh' ? '专注锁定中' : 'Focus locked'}
          </span>
        )}

        <div
          id="student-pacing-signals"
          hidden={!pacingBarOpen}
          className={`flex items-center gap-1${interactionLocked ? ' pointer-events-none opacity-40' : ''}`}
          aria-disabled={interactionLocked || undefined}
        >
          <button
            type="button"
            disabled={interactionLocked}
            aria-pressed={currentPacingSignal === 'CLEAR'}
            onClick={() => sendPacingSignal('CLEAR')}
            className={`px-2.5 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center gap-1 cursor-pointer ${
              currentPacingSignal === 'CLEAR'
                ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 ring-2 ring-emerald-500/60 shadow-xs'
                : 'hover:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
            }`}
            title={lang === 'zh' ? '听懂了，节奏适宜（再次点击取消）' : 'Clear & Optimal (Click again to cancel)'}
          >
            <span>💡</span>
            <span className="hidden sm:inline">{lang === 'zh' ? '听懂了' : 'Clear'}</span>
            {currentPacingSignal === 'CLEAR' && <span className="text-3xs ml-0.5 font-bold">✓</span>}
          </button>

          <button
            type="button"
            disabled={interactionLocked}
            aria-pressed={currentPacingSignal === 'CONFUSED'}
            onClick={() => sendPacingSignal('CONFUSED')}
            className={`px-2.5 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center gap-1 cursor-pointer ${
              currentPacingSignal === 'CONFUSED'
                ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 ring-2 ring-amber-500/60 shadow-xs'
                : 'hover:bg-amber-500/10 text-amber-700 dark:text-amber-400'
            }`}
            title={lang === 'zh' ? '有点困惑，希望老师点拨（再次点击取消）' : 'Confused (Click again to cancel)'}
          >
            <span>❓</span>
            <span className="hidden sm:inline">{lang === 'zh' ? '有疑问' : 'Confused'}</span>
            {currentPacingSignal === 'CONFUSED' && <span className="text-3xs ml-0.5 font-bold">✓</span>}
          </button>

          <button
            type="button"
            disabled={interactionLocked}
            aria-pressed={currentPacingSignal === 'TOO_FAST'}
            onClick={() => sendPacingSignal('TOO_FAST')}
            className={`px-2.5 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center gap-1 cursor-pointer ${
              currentPacingSignal === 'TOO_FAST'
                ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300 ring-2 ring-rose-500/60 shadow-xs'
                : 'hover:bg-rose-500/10 text-rose-700 dark:text-rose-400'
            }`}
            title={lang === 'zh' ? '讲得太快了，希望能慢一点（再次点击取消）' : 'Too fast (Click again to cancel)'}
          >
            <span>🐇</span>
            <span className="hidden sm:inline">{lang === 'zh' ? '讲太快' : 'Too Fast'}</span>
            {currentPacingSignal === 'TOO_FAST' && <span className="text-3xs ml-0.5 font-bold">✓</span>}
          </button>

          <button
            type="button"
            disabled={interactionLocked}
            aria-pressed={currentPacingSignal === 'SLOW'}
            onClick={() => sendPacingSignal('SLOW')}
            className={`px-2.5 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center gap-1 cursor-pointer ${
              currentPacingSignal === 'SLOW'
                ? 'bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 ring-2 ring-indigo-500/60 shadow-xs'
                : 'hover:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'
            }`}
            title={lang === 'zh' ? '讲太慢了，希望快一点（再次点击取消）' : 'Too slow (Click again to cancel)'}
          >
            <span>🐢</span>
            <span className="hidden sm:inline">{lang === 'zh' ? '讲太慢' : 'Too Slow'}</span>
            {currentPacingSignal === 'SLOW' && <span className="text-3xs ml-0.5 font-bold">✓</span>}
          </button>
        </div>

        <button
          type="button"
          onClick={() => setPacingBarOpen((open) => !open)}
          aria-expanded={pacingBarOpen}
          aria-controls="student-pacing-signals"
          data-testid="student-pacing-toggle"
          title={
            pacingBarOpen
              ? lang === 'zh'
                ? '收起反馈按钮'
                : 'Collapse feedback buttons'
              : lang === 'zh'
                ? '展开课堂反馈按钮'
                : 'Show classroom feedback buttons'
          }
          className="px-2.5 py-1.5 rounded-xl text-xs font-bold text-main hover:bg-surface-secondary transition-colors cursor-pointer whitespace-nowrap"
        >
          {pacingBarOpen ? (lang === 'zh' ? '收起' : 'Less') : lang === 'zh' ? '课堂反馈' : 'Feedback'}
        </button>
      </aside>

      {/* 课堂活动运行卡（Issue IL1C2T）：教师发起的学案问卷，限时内即时作答。
          提交仍走既有 /api/lesson-activities/:id/progress（附 runId），不新建作答通道。 */}
      {activeActivityRun && (
        <div
          data-testid="student-activity-run-card"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 w-[min(28rem,calc(100vw-2rem))] bg-surface rounded-2xl border border-indigo-500/40 p-5 shadow-2xl flex flex-col gap-3 animate-slide-up"
        >
          <div className="flex items-center justify-between border-b border-border/60 pb-2">
            <span className="text-xs font-extrabold text-indigo-600 dark:text-indigo-300 flex items-center gap-1.5">
              <ClipboardList size={14} />
              {lang === 'zh' ? '课堂活动进行中' : 'Classroom Activity'}
            </span>
            <span className="text-[11px] font-bold text-muted flex items-center gap-1">
              <Clock size={12} />
              {activeActivityRun.expired
                ? lang === 'zh'
                  ? '已结束'
                  : 'Ended'
                : typeof activeActivityRun.endsAt === 'number'
                  ? `${lang === 'zh' ? '截至' : 'Until'} ${new Date(activeActivityRun.endsAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}`
                  : lang === 'zh'
                    ? '不限时'
                    : 'No limit'}
            </span>
          </div>
          <p className="font-bold text-sm text-foreground">{activeActivityRun.activityTitle}</p>
          {runActivity ? (
            <div className="max-h-[45vh] overflow-y-auto pr-1">
              {(() => {
                const moduleProps = {
                  activity: runActivity,
                  progress: runProgress ?? undefined,
                  lang,
                  runId: activeActivityRun.runId,
                  readOnly: Boolean(activeActivityRun.expired),
                };
                // 复用既有作答卡：提交仍走 /api/lesson-activities/:id/progress（带 runId）
                switch (runActivity.type ?? activeActivityRun.activityType) {
                  case 'form':
                    return <FormActivityCard {...moduleProps} />;
                  case 'discussion':
                    return <DiscussionActivityCard {...moduleProps} />;
                  case 'survey':
                  default:
                    return <SurveyActivityCard {...moduleProps} />;
                }
              })()}
            </div>
          ) : (
            <p className="text-xs text-muted">{lang === 'zh' ? '正在加载活动内容…' : 'Loading activity content…'}</p>
          )}
        </div>
      )}

      {/* 极速单选作答弹窗 */}
      {activePoll &&
        activePoll.status === 'ACTIVE' &&
        (answerHostEnabled ? (
          <AnswerHost
            activity={{
              id: String(activePoll.id ?? ''),
              adapter: 'poll',
              title: activePoll.title,
              status: activePoll.status,
              options: activePoll.options,
              selectedKey: selectedPollOption,
            }}
            lang={lang}
            submitted={pollSubmitted}
            onSubmit={(itemKey) => submitPollVote(String(itemKey))}
          />
        ) : (
          <div
            data-testid="student-quick-poll-card"
            className="fixed bottom-20 right-6 z-50 bg-surface rounded-2xl border border-amber-500/40 p-5 shadow-2xl w-80 flex flex-col gap-3 animate-slide-up"
          >
            <div className="flex items-center justify-between border-b border-border/60 pb-2">
              <span className="text-xs font-extrabold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                <Sparkles size={14} />
                {lang === 'zh' ? '极速答题进行中' : 'Quick Poll Active'}
              </span>
              {pollSubmitted && (
                <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-bold flex items-center gap-1">
                  <CheckCircle2 size={12} />
                  {lang === 'zh' ? '已提交' : 'Submitted'}
                </span>
              )}
            </div>

            <p className="font-bold text-sm text-foreground">{activePoll.title}</p>

            <div className="grid grid-cols-2 gap-2 mt-1">
              {(activePoll.options || ['A', 'B', 'C', 'D']).map((opt: string) => {
                const isSelected = selectedPollOption === opt;
                return (
                  <button
                    key={opt}
                    disabled={pollSubmitted}
                    onClick={() => submitPollVote(opt)}
                    className={`p-3 rounded-xl font-bold text-center text-sm transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-primary-solid text-white ring-2 ring-primary-theme shadow-md scale-95'
                        : pollSubmitted
                          ? 'bg-surface-secondary text-muted opacity-60 cursor-not-allowed'
                          : 'bg-surface-secondary hover:bg-primary-theme/10 hover:border-primary-theme border border-border text-foreground'
                    }`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          </div>
        ))}

      {/* 抢答器弹窗：同一轮可被学生主动关闭（dismissedBuzzerId），
          教师开启新一轮（新的 buzzerId）或重置同一轮时自动重新弹出 */}
      {activeBuzzer && dismissedBuzzerId !== activeBuzzer.id && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setDismissedBuzzerId(activeBuzzer.id)}
        >
          <div
            className="relative bg-surface rounded-3xl border border-rose-500/50 p-8 w-full max-w-sm shadow-2xl flex flex-col items-center text-center gap-4 animate-scale-up"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 关闭出口：学生必须能自行退出全屏遮罩 */}
            <button
              onClick={() => setDismissedBuzzerId(activeBuzzer.id)}
              aria-label={lang === 'zh' ? '关闭抢答' : 'Close buzzer'}
              className="absolute top-3 right-3 p-1.5 rounded-full text-muted hover:text-foreground hover:bg-surface-secondary transition-colors cursor-pointer"
            >
              <X size={18} />
            </button>

            <h3 className="text-xl font-black text-foreground flex items-center gap-2">
              <Bell size={22} className="text-rose-700 dark:text-rose-400 animate-bounce" />
              <span>{activeBuzzer.title || '全班极速抢答'}</span>
            </h3>

            {buzzStatus === 'BUZZED' && (
              <div className="my-4 p-6 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex flex-col items-center text-center">
                <span className="text-4xl mb-2 animate-pulse">⚡</span>
                <span className="text-base font-bold text-foreground">正在提交抢答…</span>
                <span className="text-xs text-muted mt-1">请稍候，马上公布结果</span>
              </div>
            )}

            {buzzStatus === 'IDLE' && activeBuzzer.status === 'READY' && (
              <div className="my-4 flex flex-col items-center gap-3">
                <button
                  onClick={handleBuzzIn}
                  className="w-36 h-36 rounded-full bg-gradient-to-tr from-rose-700 to-rose-600 text-white font-black text-2xl shadow-xl hover:scale-105 active:scale-95 transition-all flex flex-col items-center justify-center border-4 border-white dark:border-slate-800 cursor-pointer animate-pulse"
                >
                  <Zap size={32} className="mb-1" />
                  <span>抢！</span>
                </button>
                <span className="text-xs text-muted">点击红色大按钮抢得首答权</span>
              </div>
            )}

            {buzzStatus === 'WINNER' && (
              <div className="my-4 p-6 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl flex flex-col items-center text-center">
                <span className="text-4xl mb-2">🎉</span>
                <span className="text-lg font-black text-emerald-700 dark:text-emerald-400">恭喜你率先抢答！</span>
                <span className="text-xs text-muted mt-1">请起立或开麦回答老师的问题</span>
                <button
                  onClick={() => setDismissedBuzzerId(activeBuzzer.id)}
                  className="mt-3 px-4 py-1.5 rounded-xl text-xs font-bold text-muted hover:text-foreground hover:bg-surface-secondary transition-colors cursor-pointer"
                >
                  {lang === 'zh' ? '知道了，返回课堂' : 'Got it, back to class'}
                </button>
              </div>
            )}

            {buzzStatus === 'MISSED' && (
              <div className="my-4 p-6 bg-slate-800/20 border border-border rounded-2xl flex flex-col items-center text-center">
                <span className="text-4xl mb-2">⚡</span>
                <span className="text-base font-bold text-foreground">
                  已被 {activeBuzzer.winner_student_name || '其他同学'} 抢先一步！
                </span>
                <span className="text-xs text-muted mt-1">下次手速要更快哦</span>
                <button
                  onClick={() => setDismissedBuzzerId(activeBuzzer.id)}
                  className="mt-3 px-4 py-1.5 rounded-xl text-xs font-bold text-muted hover:text-foreground hover:bg-surface-secondary transition-colors cursor-pointer"
                >
                  {lang === 'zh' ? '知道了，返回课堂' : 'Got it, back to class'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 60s 自适应结课通票模态框：AnswerHost 开关打开时经 renderer 渲染，
          关闭时保持旧组件直连（默认路径，行为不变）。 */}
      {answerHostEnabled ? (
        <AnswerHost
          activity={{ id: String(lessonId ?? ''), adapter: 'exit_ticket', title: '结课通票' }}
          lang={lang}
          rendererProps={{
            exitTicket: {
              isOpen: isExitTicketOpen,
              onClose: () => setIsExitTicketOpen(false),
              lessonId,
              studentName,
              lang,
              coreQuestion: exitTicketCoreQuestion,
              challengeQuestion: exitTicketChallengeQuestion,
              onSubmitSuccess: () => {
                exitTicketSubmittedRef.current = true;
                setExitTicketSubmitted(true);
              },
              onExitTicketFinish: onExitTicketComplete,
            },
          }}
        />
      ) : (
        <AdaptiveExitTicketModal
          isOpen={isExitTicketOpen}
          onClose={() => setIsExitTicketOpen(false)}
          lessonId={lessonId}
          studentName={studentName}
          lang={lang}
          coreQuestion={exitTicketCoreQuestion}
          challengeQuestion={exitTicketChallengeQuestion}
          onSubmitSuccess={() => {
            exitTicketSubmittedRef.current = true;
            setExitTicketSubmitted(true);
          }}
          onExitTicketFinish={onExitTicketComplete}
        />
      )}

      {/* 课内即时测评：收到发起广播后的提示卡片 */}
      {classroomAssessment && assessmentModalState === 'prompt' && (
        <div
          data-testid="student-classroom-assessment-card"
          className="fixed bottom-20 left-6 z-50 bg-surface rounded-2xl border border-indigo-500/40 p-5 shadow-2xl w-80 flex flex-col gap-3 animate-slide-up"
        >
          <div className="flex items-center justify-between border-b border-border/60 pb-2">
            <span className="text-xs font-extrabold text-indigo-700 dark:text-indigo-400 flex items-center gap-1.5">
              <ClipboardList size={14} />
              {lang === 'zh' ? '随堂测评已发起' : 'Classroom Assessment'}
            </span>
            <button
              onClick={() => setAssessmentModalState('closed')}
              aria-label={lang === 'zh' ? '关闭' : 'Close'}
              className="p-1 rounded-lg text-muted hover:text-foreground cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>

          <p className="font-bold text-sm text-foreground">{classroomAssessment.title}</p>

          <div className="flex items-center gap-2 text-2xs text-muted flex-wrap">
            <span className="px-2 py-0.5 rounded-full bg-surface-secondary border border-theme">
              {classroomAssessment.kind === 'exam'
                ? lang === 'zh'
                  ? '考试'
                  : 'Exam'
                : classroomAssessment.kind === 'survey'
                  ? lang === 'zh'
                    ? '问卷'
                    : 'Survey'
                  : lang === 'zh'
                    ? '测试'
                    : 'Quiz'}
            </span>
            <span>
              {classroomAssessment.totalItems} {lang === 'zh' ? '道题' : 'items'}
            </span>
            <span>
              {lang === 'zh' ? '满分' : 'Total'} {classroomAssessment.maxScore}
            </span>
            {classroomAssessment.durationSec && (
              <span className="inline-flex items-center gap-1">
                <Clock size={11} />
                {Math.round(classroomAssessment.durationSec / 60)} {lang === 'zh' ? '分钟' : 'min'}
              </span>
            )}
          </div>

          {assessmentError && (
            <p className="text-2xs text-rose-600 bg-rose-50 dark:bg-rose-950/40 p-1.5 rounded-lg">{assessmentError}</p>
          )}

          <button
            type="button"
            onClick={() => void startClassroomAssessmentAttempt()}
            disabled={assessmentLoading}
            className="w-full py-2 px-3 rounded-xl bg-indigo-600 text-white font-bold text-xs hover:bg-indigo-700 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {assessmentLoading ? <span className="animate-spin text-xs">⏳</span> : <Play size={13} />}
            {lang === 'zh' ? '立即开始作答' : 'Start Assessment'}
          </button>
        </div>
      )}

      {/* 课内测评答题模态框（全屏/大视窗接管） */}
      {assessmentModalState === 'answering' && assessmentPayload && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 animate-fade-in">
          <div className="w-full max-w-4xl h-[92vh] flex flex-col">
            <AssessmentRunner
              lang={lang}
              payload={assessmentPayload}
              initialAnswers={assessmentPayload.answers}
              onSubmitted={(result) => {
                setAssessmentResult(result);
                setAssessmentModalState('result');
              }}
              onExit={() => setAssessmentModalState('closed')}
            />
          </div>
        </div>
      )}

      {/* 课内测评提交后结果查看模态框 */}
      {assessmentModalState === 'result' && assessmentResult && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 animate-fade-in">
          <div className="w-full max-w-4xl h-[92vh] flex flex-col">
            <ResultView
              lang={lang}
              result={assessmentResult}
              onBack={() => {
                setAssessmentModalState('closed');
                setClassroomAssessment(null);
                setAssessmentPayload(null);
                setAssessmentResult(null);
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
