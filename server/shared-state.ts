// ── Shared module-level state (extracted verbatim from server.ts) ──
// Lesson timeline segments are imported by server.ts and by the route modules
// via the ServerContext. They were module-level `const`s at the top of
// server.ts and are re-exported here so the monolith can be decomposed
// without changing behavior.
//
// NOTE: MFE（Module Federation）边界已于 v0.5.0 彻底移除：`mfe-whiteboard`
// 包只剩空 dist 残留、`mfe_remotes` 表无任何写入方、`GET /api/mfe/remotes`
// 无任何调用方。`MF_REMOTE_CACHE` 及其 TTL/容量治理连同路由一并删除；
// `mfe_remotes` 表仅作为迁移历史保留，不再读写。

// ── Lesson Active Segments ──────────────────────────────────────────────────
/** Active timeline segments for lessons, shared with agents to bind new items */
const MAX_ACTIVE_SEGMENTS = 500;
export const lessonActiveSegments = new Map<string, string>(); // lessonId -> activeSegmentId

export function setActiveSegment(lessonId: string, segmentId: string): void {
  lessonActiveSegments.set(lessonId, segmentId);
  while (lessonActiveSegments.size > MAX_ACTIVE_SEGMENTS) {
    const oldest = lessonActiveSegments.keys().next().value;
    if (oldest === undefined) break;
    lessonActiveSegments.delete(oldest);
  }
}

// ── Whiteboard Tiling Broadcast State ───────────────────────────────────────
/**
 * 白板「平铺状态」广播缓存（Issue IL043R）。
 *
 * 教师开启/关闭平铺、拖拽切分或拖动分割条后，平铺状态通过
 * `teacher-broadcast-tiling` 广播给学生端。学生可能**晚于**这次广播进入课节
 * （或中途重连），因此服务端保留每个课节最近一次的平铺状态，
 * 在学生 `enter-lesson` / `join-room` 时补发一次。
 *
 * 只存**状态**不存几何：学生端拿到状态后用**自己的画布尺寸**重算同一套平铺算法。
 */
export interface LessonTilingState {
  /** 教师是否处于自动平铺状态 */
  enabled: boolean;
  /** 单边全域切分偏好 */
  stackDirection?: 'bottom-full' | 'top-full' | 'left-full' | 'right-full';
  /** 实际生效的首个切分方向（'vertical' = 左右分栏，'horizontal' = 上下分栏） */
  firstSplit?: 'vertical' | 'horizontal';
  /** 平铺顺序提示（元素 id 数组） */
  tileOrder?: string[];
  /**
   * 教师端手工布局（拖拽切分 / 拖动分割条）的完整布局，已按教师画布归一化。
   * 缺省表示标准 BSP 平铺。
   */
  layout?: Array<{
    id: string;
    shape: 'rect' | 'circle';
    x: number;
    y: number;
    width?: number;
    height?: number;
    radius?: number;
  }>;
}

const MAX_LESSON_TILING_STATES = 500;
export const lessonTilingStates = new Map<string, LessonTilingState>(); // lessonId -> tiling state

export function setLessonTilingState(lessonId: string, state: LessonTilingState): void {
  if (!lessonId) return;
  if (!lessonTilingStates.has(lessonId) && lessonTilingStates.size >= MAX_LESSON_TILING_STATES) {
    const oldestKey = lessonTilingStates.keys().next().value;
    if (oldestKey !== undefined) {
      lessonTilingStates.delete(oldestKey);
    }
  }
  lessonTilingStates.set(lessonId, state);
}

export function getLessonTilingState(lessonId: string): LessonTilingState | undefined {
  return lessonTilingStates.get(lessonId);
}

// ── Lesson Presentation (学生演示) ──────────────────────────────────────────
/**
 * 课堂演示租约：同一课节同一时刻只允许一名学生演示。
 *
 * 与平铺状态一样是**运行时状态**：服务端重启后丢失，由教师重新发起。
 * 权限判定（白板写入、界面广播）全部以这里的租约为准，客户端不能自称演示者。
 */
export type StudentLessonTabId = 'whiteboard' | 'courseware' | 'assignment' | 'xuean';

export interface LessonPresenterState {
  lessonId: string;
  classId: string | null;
  studentId: string;
  studentName: string;
  /** 当前拥有广播权的学生 socket；多标签页时只有一个 owner。 */
  socketId: string;
  startedBy: string;
  startedAt: number;
  tab: StudentLessonTabId;
  page: number | null;
  segmentId: string | null;
  /** 断线宽限的到期时间；存在表示 owner socket 已断开、等待重连。 */
  expiresAt?: number;
}

const MAX_LESSON_PRESENTERS = 500;
export const lessonPresenters = new Map<string, LessonPresenterState>();

export function setLessonPresenter(lessonId: string, state: LessonPresenterState): void {
  if (!lessonId) return;
  if (!lessonPresenters.has(lessonId) && lessonPresenters.size >= MAX_LESSON_PRESENTERS) {
    const oldestKey = lessonPresenters.keys().next().value;
    if (oldestKey !== undefined) lessonPresenters.delete(oldestKey);
  }
  lessonPresenters.set(lessonId, state);
}

export function getLessonPresenter(lessonId: string): LessonPresenterState | undefined {
  return lessonPresenters.get(lessonId);
}

export function deleteLessonPresenter(lessonId: string): LessonPresenterState | undefined {
  const state = lessonPresenters.get(lessonId);
  lessonPresenters.delete(lessonId);
  return state;
}

// ── Classroom Active Countdowns ──────────────────────────────────────────────
export interface ActiveCountdownState {
  totalDuration: number;
  timeRemaining: number;
  isRunning: boolean;
  isPaused: boolean;
  label: string;
  endsAt: number | null;
  updatedAt: number;
  lessonId?: string;
  /** 教师已关闭倒计时：学生端据此隐藏横幅，直至重新 start / resume */
  dismissed?: boolean;
}

const MAX_ACTIVE_COUNTDOWNS = 500;
export const activeCountdowns = new Map<string, ActiveCountdownState>();

export function setActiveCountdownBounded(lessonId: string, state: ActiveCountdownState): void {
  if (!activeCountdowns.has(lessonId) && activeCountdowns.size >= MAX_ACTIVE_COUNTDOWNS) {
    const oldestKey = activeCountdowns.keys().next().value;
    if (oldestKey !== undefined) {
      activeCountdowns.delete(oldestKey);
    }
  }
  activeCountdowns.set(lessonId, state);
}

/**
 * 集中清理指定课节的所有内存中常驻运行时状态（分段、倒计时、平铺广播缓存与演示租约）。
 *
 * ⚠️ 调用方必须先用 `clearLessonPresentation(lessonId)`（`server/presence.ts`）结束
 * 进行中的学生演示：本函数只删内存 Map，不广播也不写审计，直接删租约会让客户端
 * 永远停在「演示中」。
 */
export function clearLessonRuntimeState(lessonId: string): void {
  if (!lessonId) return;
  lessonActiveSegments.delete(lessonId);
  activeCountdowns.delete(lessonId);
  lessonTilingStates.delete(lessonId);
  lessonPresenters.delete(lessonId);
}
