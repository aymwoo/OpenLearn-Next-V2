import {
  deleteLessonPresenter,
  getLessonPresenter,
  lessonPresenters,
  setLessonPresenter,
  type LessonPresenterState,
  type StudentLessonTabId,
} from '../shared-state.js';

/**
 * 学生演示租约服务。
 *
 * 互动课堂的「教师指定学生演示」用一个按课节唯一的租约表达：
 * 被指定的学生在租约有效期内临时获得本课节白板的写权限与课堂界面广播权限，
 * 其他学生继续用现有的 `whiteboard-sync` / `student-lesson-tab-changed` 等
 * 处理器跟随。租约只存在于服务端内存，客户端不能自称演示者。
 */

export type PresentationStopReason =
  'teacher-stopped' | 'student-stopped' | 'disconnected' | 'lesson-ended' | 'takeover';

export interface PresentationStartInput {
  lessonId: string;
  classId: string | null;
  studentId: string;
  studentName: string;
  socketId: string;
  startedBy: string;
}

export type PresentationStartResult =
  | { ok: true; state: LessonPresenterState }
  | { ok: false; code: 'PRESENTATION_ACTIVE' | 'INVALID_INPUT'; error: string };

export interface StudentPresentationChangedPayload {
  lessonId: string;
  classId: string | null;
  active: boolean;
  presenter?: { studentId: string; studentName: string };
  tab?: StudentLessonTabId;
  page?: number | null;
  segmentId?: string | null;
  reason?: PresentationStopReason;
}

/** 演示者断线后的重连宽限：超时则自动结束演示。 */
export const PRESENTATION_DISCONNECT_GRACE_MS = 15_000;

const PRESENTATION_TABS: ReadonlySet<string> = new Set(['whiteboard', 'courseware', 'assignment', 'xuean']);
const MAX_PAGE_INDEX = 100_000;

/** 构造下发给客户端的演示状态载荷。 */
export function toPresentationPayload(
  state: LessonPresenterState,
  active: boolean,
  reason?: PresentationStopReason,
): StudentPresentationChangedPayload {
  if (!active) {
    return {
      lessonId: state.lessonId,
      classId: state.classId,
      active: false,
      ...(reason ? { reason } : {}),
    };
  }
  return {
    lessonId: state.lessonId,
    classId: state.classId,
    active: true,
    presenter: { studentId: state.studentId, studentName: state.studentName },
    tab: state.tab,
    page: state.page,
    segmentId: state.segmentId,
  };
}

function normalizeIds(ids: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
}

export class PresentationService {
  /** lessonId → 断线宽限定时器 */
  private readonly graceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * 指定学生演示。
   *
   * 同一学生重复指定是幂等的（刷新 owner socket、取消宽限）；
   * 同一课节已有其他学生演示时返回 `PRESENTATION_ACTIVE`。
   */
  start(input: PresentationStartInput): PresentationStartResult {
    const lessonId = typeof input?.lessonId === 'string' ? input.lessonId : '';
    const studentId = typeof input?.studentId === 'string' ? input.studentId : '';
    const socketId = typeof input?.socketId === 'string' ? input.socketId : '';
    if (!lessonId || !studentId || !socketId) {
      return { ok: false, code: 'INVALID_INPUT', error: 'lessonId, studentId and socketId are required' };
    }

    const existing = getLessonPresenter(lessonId);
    if (existing) {
      if (existing.studentId === studentId) {
        this.clearGrace(lessonId);
        const next: LessonPresenterState = { ...existing, socketId, expiresAt: undefined };
        setLessonPresenter(lessonId, next);
        return { ok: true, state: next };
      }
      return {
        ok: false,
        code: 'PRESENTATION_ACTIVE',
        error: 'Another student is already presenting in this lesson',
      };
    }

    // 没有租约，但可能残留上一份租约的宽限定时器（租约被 clearLessonRuntimeState
    // 直接清理时不会经过 service）。创建新租约前必须取消，否则新租约的 owner
    // 断线会被陈旧定时器吞掉，导致演示永不结束。
    this.clearGrace(lessonId);

    const state: LessonPresenterState = {
      lessonId,
      classId: input.classId ?? null,
      studentId,
      studentName: input.studentName || studentId,
      socketId,
      startedBy: input.startedBy,
      startedAt: Date.now(),
      tab: 'whiteboard',
      page: null,
      segmentId: null,
    };
    setLessonPresenter(lessonId, state);
    return { ok: true, state };
  }

  /** 结束演示，返回被清理的租约（没有则返回 null）。 */
  stop(lessonId: string, _reason: PresentationStopReason): LessonPresenterState | null {
    if (!lessonId) return null;
    this.clearGrace(lessonId);
    return deleteLessonPresenter(lessonId) ?? null;
  }

  /** 按学生结束其所在课节的演示（离课、切课时使用）。 */
  stopByStudent(studentId: string, reason: PresentationStopReason): LessonPresenterState | null {
    const state = this.getByStudent(studentId);
    if (!state) return null;
    return this.stop(state.lessonId, reason);
  }

  get(lessonId: string): LessonPresenterState | undefined {
    return getLessonPresenter(lessonId);
  }

  getByStudent(studentId: string | null | undefined): LessonPresenterState | undefined {
    if (!studentId) return undefined;
    for (const state of lessonPresenters.values()) {
      if (state.studentId === studentId) return state;
    }
    return undefined;
  }

  getBySocket(socketId: string | null | undefined): LessonPresenterState | undefined {
    if (!socketId) return undefined;
    for (const state of lessonPresenters.values()) {
      if (state.socketId === socketId) return state;
    }
    return undefined;
  }

  isPresenter(lessonId: string, studentId: string | null | undefined): boolean {
    return this.isPresenterAmong(lessonId, [studentId]);
  }

  /**
   * 学生身份在仓库里有 `userId` / `studentId` / `registeredStudentId` 几种口径，
   * 同一人可能只命中其中一个；调用方把候选 id 全传进来，任一匹配即视为本人。
   */
  isPresenterAmong(lessonId: string, ids: ReadonlyArray<string | null | undefined>): boolean {
    const state = getLessonPresenter(lessonId);
    if (!state) return false;
    return normalizeIds(ids).includes(state.studentId);
  }

  isPresenterSocket(lessonId: string, socketId: string | null | undefined): boolean {
    const state = getLessonPresenter(lessonId);
    return !!state && !!socketId && state.socketId === socketId;
  }

  /** 更新演示端上报的状态（只做白名单与范围裁剪）。 */
  updateState(
    lessonId: string,
    patch: Partial<Pick<LessonPresenterState, 'tab' | 'page' | 'segmentId'>>,
  ): LessonPresenterState | undefined {
    const state = getLessonPresenter(lessonId);
    if (!state) return undefined;
    const next: LessonPresenterState = { ...state };
    if (patch.tab !== undefined && PRESENTATION_TABS.has(patch.tab)) {
      next.tab = patch.tab;
    }
    if (patch.page !== undefined && patch.page !== null) {
      const page = Number(patch.page);
      if (Number.isInteger(page) && page >= 0 && page <= MAX_PAGE_INDEX) next.page = page;
    }
    if (patch.segmentId !== undefined) {
      next.segmentId = typeof patch.segmentId === 'string' && patch.segmentId ? patch.segmentId.slice(0, 128) : null;
    }
    setLessonPresenter(lessonId, next);
    return next;
  }

  /**
   * 重新绑定 owner socket。
   *
   * 默认只在断线宽限期内生效：同一学生的另一个标签页在 owner 仍在线时
   * 不应抢走广播权。`force` 用于确认 owner 已失效的场景。
   */
  bindSocket(lessonId: string, studentId: string, socketId: string, force = false): boolean {
    const state = getLessonPresenter(lessonId);
    if (!state || state.studentId !== studentId || !socketId) return false;
    if (!force && state.expiresAt === undefined) return false;
    this.clearGrace(lessonId);
    setLessonPresenter(lessonId, { ...state, socketId, expiresAt: undefined });
    return true;
  }

  /**
   * owner socket 断开：进入宽限期。
   *
   * @param onExpire 宽限超时且没有重连时调用，由调用方负责广播结束事件。
   * @returns 当前租约（不存在该 socket 的租约时返回 null）。
   */
  handleDisconnect(socketId: string, onExpire: (state: LessonPresenterState) => void): LessonPresenterState | null {
    const state = this.getBySocket(socketId);
    if (!state) return null;

    // 同一课节可能残留上一次断线（或上一份租约）的定时器：先清掉再按当前
    // owner socket 重新计时，避免 `handleDisconnect` 被直接短路、租约永不回收。
    this.clearGrace(state.lessonId);

    const expiresAt = Date.now() + PRESENTATION_DISCONNECT_GRACE_MS;
    setLessonPresenter(state.lessonId, { ...state, expiresAt });

    const timer = setTimeout(() => {
      // 只清理自己注册的槽位：期间可能有新租约 / 新定时器复用同一 lessonId。
      if (this.graceTimers.get(state.lessonId) === timer) {
        this.graceTimers.delete(state.lessonId);
      }
      const current = getLessonPresenter(state.lessonId);
      // 宽限期内已重连/换 socket：不再结束。
      if (!current || current.socketId !== socketId) return;
      const stopped = this.stop(state.lessonId, 'disconnected');
      if (stopped) onExpire(stopped);
    }, PRESENTATION_DISCONNECT_GRACE_MS);
    // 不阻塞测试 / 进程退出。
    (timer as { unref?: () => void }).unref?.();
    this.graceTimers.set(state.lessonId, timer);
    return state;
  }

  /** 清理单个课节（课节结束时调用，不触发广播）。 */
  clear(lessonId: string): void {
    this.clearGrace(lessonId);
    deleteLessonPresenter(lessonId);
  }

  private clearGrace(lessonId: string): void {
    const timer = this.graceTimers.get(lessonId);
    if (!timer) return;
    clearTimeout(timer);
    this.graceTimers.delete(lessonId);
  }
}

export const presentationService = new PresentationService();
