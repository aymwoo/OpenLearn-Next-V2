import type Database from 'better-sqlite3';
import { randomId } from '../utils/id.js';
import { deriveAcademicYear } from '../utils/academic-year.js';
import {
  assertSessionClassChangeAllowed,
  CLASS_LOCK_MESSAGE,
  isInProgressClassLocked,
} from './classroom-class-lock.js';
import type { Server } from 'socket.io';
import { emitClassroomEvent } from '../presence.js';
import type {
  ClassroomLifecycleStage,
  ClassroomStageGuard,
  IClassroomLifecycleService,
  IClassroomActivityCatalog,
  QuickActivityDescriptor,
  StageGuardResult,
} from '../../packages/core/di/interfaces.js';

/** 已归档会话阶段：getOrCreateSession/动态流等按「活动会话」查询时排除此阶段 */
export const ARCHIVED_REPORT_STAGE = 'ARCHIVED_REPORT';

/**
 * 本服务依赖的内核事件总线最小契约。
 *
 * 只声明用到的方法，便于单测注入 mock，也避免服务直接引用全局容器
 * （真实实现由 `server.ts` 在构造时注入）。
 */
export interface ClassroomServiceEventBus {
  publish(event: { id: string; type: string; source: string; payload: unknown; timestamp: number }): unknown;
}

/** 会话不存在：路由层通常已先做 404 判定，这里兜住并发删除的竞态。 */
function sessionNotFound(sessionId: string): Error & { status: number } {
  return Object.assign(new Error(`Session "${sessionId}" not found`), { status: 404 });
}

/**
 * 单个课堂门禁的执行超时（D-3 决策）。
 *
 * 与 `StageGuardPipeline` 的 1500ms 保持一致 —— 同一类判定不该有两套时限。
 * 可用 `OPENLEARN_CLASSROOM_GUARD_TIMEOUT_MS` 覆盖。
 */
const CLASSROOM_GUARD_TIMEOUT_MS = (() => {
  const raw = process.env.OPENLEARN_CLASSROOM_GUARD_TIMEOUT_MS;
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1500;
})();

/**
 * 门禁执行策略（D-3 决策）：默认 **fail-close**。
 *
 * 旧行为（fail-open）有两个问题，且第二个比第一个严重：
 *   ① 抛异常只记日志就继续 —— 守卫失效被静默吞掉；
 *   ② **根本没有超时** —— 插件 guard 挂起会让这个 HTTP 请求永久挂起。
 *      该方法由 `routes/classroom.ts` 的 `POST /api/classroom/sessions/:id/stage`
 *      调用（教师鉴权端点），一个挂起的插件守卫就能让环节流转接口不可用。
 */
type ClassroomGuardPolicy = 'fail-close' | 'fail-open';

/**
 * 执行单个门禁，带超时与异常保护。
 *
 * 注意与 `StageGuardPipeline` 的区别：这里超时一律 fail-close —— 环节流转是
 * 教师侧的单次请求，超时的守卫几乎总是插件故障（正常判定是内存操作，不该耗秒），
 * 不存在「宁可放行」的合理性。要恢复旧行为可传 `policy: 'fail-open'`。
 */
async function runClassroomGuard(
  owner: string,
  guard: ClassroomStageGuard,
  currentStage: ClassroomLifecycleStage,
  toStage: ClassroomLifecycleStage,
  meta: { lessonId: string; classId?: string; actorId: string },
  policy: ClassroomGuardPolicy,
): Promise<{ blocked: boolean; reason?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const guardPromise = (async () => guard(currentStage, toStage, meta))();

  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve(null);
    }, CLASSROOM_GUARD_TIMEOUT_MS);
  });

  try {
    const check = (await Promise.race([guardPromise, timeoutPromise])) as boolean | StageGuardResult | null;

    if (check === null) {
      console.error(`[ClassroomLifecycle] Guard '${owner}' timed out after ${CLASSROOM_GUARD_TIMEOUT_MS}ms.`);
      if (timedOut) {
        // 超时后 guard 可能仍挂着；吸收迟到的 reject 避免 unhandledRejection
        void Promise.resolve(guardPromise).catch(() => {
          /* 已按超时处理 */
        });
      }
      if (policy === 'fail-open') return { blocked: false };
      return { blocked: true, reason: `门禁插件 '${owner}' 响应超时，环节流转被拒绝。` };
    }

    if (typeof check === 'boolean') {
      return check ? { blocked: false } : { blocked: true, reason: `Guard from '${owner}' blocked transition.` };
    }
    if (typeof check === 'object' && check !== null && !check.allowed) {
      return { blocked: true, reason: check.reason || `Blocked by guard '${owner}'.` };
    }
    return { blocked: false };
  } catch (err) {
    console.error(`[ClassroomLifecycle] Guard '${owner}' threw an error:`, err);
    if (policy === 'fail-open') return { blocked: false };
    return { blocked: true, reason: `门禁插件 '${owner}' 执行出错，环节流转被拒绝。` };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class ClassroomRuntimeService implements IClassroomLifecycleService, IClassroomActivityCatalog {
  private db: Database.Database;
  private io?: Server;
  private stageGuards = new Map<string, ClassroomStageGuard>();
  private activityProviders = new Map<string, QuickActivityDescriptor>();
  /** D-3：门禁失效策略，默认 fail-close。构造时可用 options 覆盖。 */
  private readonly guardPolicy: ClassroomGuardPolicy;
  /** 归档事件发布；未注入时跳过（单测/无内核上下文场景）。 */
  private readonly eventBus?: ClassroomServiceEventBus;
  /** 课节无活动会话时的运行态清理；未注入时跳过（由 `server.ts` 提供真实实现）。 */
  private readonly closeSessionRuntime?: (lessonId: string) => void;

  /**
   * @param options.guardPolicy 门禁失效策略。默认 `'fail-close'`（D-3 决策）。
   *   传 `'fail-open'` 可恢复旧行为（守卫超时/抛错仍放行）—— 但注意旧行为
   *   **没有超时上限**，插件守卫挂起会让本服务的 HTTP 接口永久不可用。
   *
   * 这里的守卫只约束四阶段课堂生命周期
   * （PRE_CLASS_READY → IN_CLASS_TEACHING → WRAP_UP_EXIT_TICKET → ARCHIVED_REPORT）。
   * 教学环节（timeline segment）的进入条件由 `SegmentGateService` 单独判定，
   * 不再并入 `transitionStage`。内核 `StageGuardPipeline` 仍服务资源级
   * `enforceStageAccess` 与 `POST /api/lessons/:id/stage-access`。
   */
  constructor(
    db: Database.Database,
    io?: Server,
    options?: {
      guardPolicy?: ClassroomGuardPolicy;
      /** 归档会话后发布 `classroom.session.archived` 的事件总线。 */
      eventBus?: ClassroomServiceEventBus;
      /** 会话归档/删除后，若课节已无活动会话则清理运行态（内存 Map/演示/学生锁定）。 */
      closeSessionRuntime?: (lessonId: string) => void;
    },
  ) {
    this.db = db;
    this.io = io;
    this.guardPolicy = options?.guardPolicy ?? 'fail-close';
    this.eventBus = options?.eventBus;
    this.closeSessionRuntime = options?.closeSessionRuntime;
  }

  public setSocketIO(io: Server): void {
    this.io = io;
  }

  // ── IClassroomLifecycleService Implementation ───────────────────────────

  public async getStage(lessonId: string): Promise<ClassroomLifecycleStage> {
    const row = this.db
      .prepare('SELECT stage FROM classroom_sessions WHERE lesson_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(lessonId) as { stage: ClassroomLifecycleStage } | undefined;

    return row?.stage || 'PRE_CLASS_READY';
  }

  public async getOrCreateSession(lessonId: string, teacherId: string, classId?: string): Promise<any> {
    let session = this.db
      .prepare('SELECT * FROM classroom_sessions WHERE lesson_id = ? AND stage != ? ORDER BY created_at DESC LIMIT 1')
      .get(lessonId, ARCHIVED_REPORT_STAGE) as any;

    if (!session) {
      const id = randomId('cs_');
      const checkinCode = Math.floor(1000 + Math.random() * 9000).toString();
      const now = Date.now();
      this.db
        .prepare(
          `
          INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, academic_year)
          VALUES (?, ?, ?, ?, 'PRE_CLASS_READY', ?, ?, ?)
        `,
        )
        .run(id, lessonId, classId || null, teacherId, checkinCode, now, deriveAcademicYear(now));

      session = this.db.prepare('SELECT * FROM classroom_sessions WHERE id = ?').get(id);
    } else if (classId && session.class_id !== classId) {
      // 授课中 / 结课通票阶段班级已锁定。课前准备仍允许起始门户重选。
      assertSessionClassChangeAllowed(session, classId);
      this.db.prepare('UPDATE classroom_sessions SET class_id = ? WHERE id = ?').run(classId, session.id);
      session = this.db.prepare('SELECT * FROM classroom_sessions WHERE id = ?').get(session.id);
    }
    return session;
  }

  public registerStageGuard(owner: string, guard: ClassroomStageGuard): void {
    this.stageGuards.set(owner, guard);
  }

  public unregisterStageGuard(owner: string): void {
    this.stageGuards.delete(owner);
  }

  public async transitionStage(
    lessonId: string,
    toStage: ClassroomLifecycleStage,
    actorId: string,
    classId?: string,
  ): Promise<{ success: boolean; stage: ClassroomLifecycleStage; reason?: string }> {
    const currentStage = await this.getStage(lessonId);

    const existing = this.db
      .prepare('SELECT class_id, stage FROM classroom_sessions WHERE lesson_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(lessonId) as { class_id?: string | null; stage?: string | null } | undefined;
    if (
      existing &&
      classId &&
      existing.class_id &&
      existing.class_id !== classId &&
      isInProgressClassLocked(existing.stage)
    ) {
      return { success: false, stage: currentStage, reason: `CLASS_LOCKED: ${CLASS_LOCK_MESSAGE}` };
    }

    // P0-2 修复：环节合法性白名单，允许正向推进与由课后/简报回退白板或准备
    const ALLOWED: Record<string, string[]> = {
      PRE_CLASS_READY: ['IN_CLASS_TEACHING'],
      IN_CLASS_TEACHING: ['WRAP_UP_EXIT_TICKET'],
      WRAP_UP_EXIT_TICKET: ['IN_CLASS_TEACHING', 'ARCHIVED_REPORT'],
      ARCHIVED_REPORT: ['IN_CLASS_TEACHING', 'PRE_CLASS_READY'],
    };
    const allowedNext = ALLOWED[currentStage] || [];
    if (!allowedNext.includes(toStage)) {
      return { success: false, stage: currentStage, reason: `Illegal transition ${currentStage} -> ${toStage}` };
    }

    // 仅执行注册在本服务上的生命周期守卫。
    // D-3：默认 fail-close —— 守卫超时/抛错都拒绝流转（此前无超时且抛错仅记日志）。
    // 不调用内核 StageGuardPipeline：那条管线若被挂上练习/作业条件，
    // 会把 PRE_CLASS → TEACHING 也拦住。环节条件走 SegmentGateService。
    for (const [owner, guard] of this.stageGuards) {
      const outcome = await runClassroomGuard(
        owner,
        guard,
        currentStage,
        toStage,
        { lessonId, classId, actorId },
        this.guardPolicy,
      );
      if (outcome.blocked) {
        return { success: false, stage: currentStage, reason: outcome.reason };
      }
    }

    const now = Date.now();
    let session = this.db
      .prepare('SELECT * FROM classroom_sessions WHERE lesson_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(lessonId) as any;

    if (!session) {
      session = await this.getOrCreateSession(lessonId, actorId, classId);
    }

    const startedAt = toStage === 'IN_CLASS_TEACHING' && !session.started_at ? now : session.started_at;
    const endedAt = toStage === 'ARCHIVED_REPORT' ? now : session.ended_at;

    this.db
      .prepare(
        `
        UPDATE classroom_sessions
        SET stage = ?, class_id = coalesce(?, class_id), started_at = ?, ended_at = ?
        WHERE id = ?
      `,
      )
      .run(toStage, classId || null, startedAt, endedAt, session.id);

    // Broadcast stage transition to the lesson and class socket rooms (union delivery)
    if (this.io) {
      const payload = {
        lessonId,
        sessionId: session.id,
        stage: toStage,
        fromStage: currentStage,
        timestamp: now,
      };
      emitClassroomEvent(this.io, lessonId, 'classroom:stage_changed', payload, {
        classId: classId || session.class_id || null,
      });
    }

    return { success: true, stage: toStage };
  }

  // ── 会话归档 / 级联删除（从 routes/classroom.ts 下沉） ───────────────────

  /**
   * 手动归档会话：置为 `ARCHIVED_REPORT`、补齐 `ended_at`，随后清理课节运行态、
   * 广播阶段变更并发布归档事件。
   *
   * @param actor 操作者标识。当前仅作为后续审计/授权收口（P2）的入参保留，
   *   归档事件载荷保持不变以兼容既有订阅方。
   */
  public archiveSession(
    sessionId: string,
    actor: string,
  ): { sessionId: string; stage: typeof ARCHIVED_REPORT_STAGE; endedAt: number } {
    // actor 预留给 P2 授权/审计收口；当前归档事件载荷保持不变。
    void actor;
    const session = this.db
      .prepare('SELECT lesson_id, class_id, ended_at FROM classroom_sessions WHERE id = ?')
      .get(sessionId) as { lesson_id: string; class_id: string | null; ended_at: number | null } | undefined;
    if (!session) throw sessionNotFound(sessionId);

    const now = Date.now();
    const endedAt = session.ended_at || now;

    this.db
      .prepare('UPDATE classroom_sessions SET stage = ?, ended_at = ? WHERE id = ?')
      .run(ARCHIVED_REPORT_STAGE, endedAt, sessionId);

    this.closeSessionRuntime?.(session.lesson_id);

    try {
      emitClassroomEvent(
        this.io,
        session.lesson_id,
        'classroom:stage_changed',
        {
          lessonId: session.lesson_id,
          stage: ARCHIVED_REPORT_STAGE,
          classId: session.class_id,
          sessionId,
        },
        { classId: session.class_id },
      );
    } catch {}

    try {
      void this.eventBus?.publish({
        id: randomId('evt-cs-arch-'),
        type: 'classroom.session.archived',
        source: 'classroom.session',
        payload: { sessionId, lessonId: session.lesson_id, classId: session.class_id },
        timestamp: now,
      });
    } catch {}

    return { sessionId, stage: ARCHIVED_REPORT_STAGE, endedAt };
  }

  /**
   * 级联物理删除会话及其全部课堂子表数据（单事务，失败整体回滚）。
   *
   * 事务体与迁移前路由内实现逐句一致，仅额外统计各表删除行数。
   *
   * @param actor 操作者标识。当前仅作为后续审计/授权收口（P2）的入参保留。
   */
  public deleteSessionCascade(
    sessionId: string,
    actor: string,
  ): { deletedId: string; deleted: Record<string, number> } {
    // actor 预留给 P2 授权/审计收口；当前广播载荷保持不变。
    void actor;
    const session = this.db
      .prepare('SELECT lesson_id, class_id FROM classroom_sessions WHERE id = ?')
      .get(sessionId) as { lesson_id: string; class_id: string | null } | undefined;
    if (!session) throw sessionNotFound(sessionId);

    const deleted: Record<string, number> = {};

    const deleteTransaction = this.db.transaction(() => {
      // 1. 删除 poll_votes 与 quick_polls
      const polls = this.db.prepare('SELECT id FROM classroom_quick_polls WHERE session_id = ?').all(sessionId) as {
        id: string;
      }[];
      if (polls.length > 0) {
        const pollIds = polls.map((p) => p.id);
        const placeholders = pollIds.map(() => '?').join(',');
        deleted.classroom_poll_votes = this.db
          .prepare(`DELETE FROM classroom_poll_votes WHERE poll_id IN (${placeholders})`)
          .run(...pollIds).changes;
      }
      deleted.classroom_quick_polls = this.db
        .prepare('DELETE FROM classroom_quick_polls WHERE session_id = ?')
        .run(sessionId).changes;

      // 2. 抢答器
      deleted.classroom_buzzers = this.db
        .prepare('DELETE FROM classroom_buzzers WHERE session_id = ?')
        .run(sessionId).changes;

      // 3. 结课通票
      deleted.classroom_exit_tickets = this.db
        .prepare('DELETE FROM classroom_exit_tickets WHERE session_id = ?')
        .run(sessionId).changes;

      // 4. 节奏信号
      deleted.classroom_pacing_signals = this.db
        .prepare('DELETE FROM classroom_pacing_signals WHERE session_id = ?')
        .run(sessionId).changes;

      // 5. 课堂弹幕
      deleted.classroom_danmaku = this.db
        .prepare('DELETE FROM classroom_danmaku WHERE session_id = ?')
        .run(sessionId).changes;

      // 6. 互评任务与相关表
      deleted.classroom_peer_review_tasks = this.db
        .prepare('DELETE FROM classroom_peer_review_tasks WHERE session_id = ?')
        .run(sessionId).changes;
      deleted.classroom_peer_reviews = this.db
        .prepare('DELETE FROM classroom_peer_reviews WHERE session_id = ?')
        .run(sessionId).changes;
      deleted.classroom_peer_badges = this.db
        .prepare('DELETE FROM classroom_peer_badges WHERE session_id = ?')
        .run(sessionId).changes;
      deleted.classroom_peer_nominations = this.db
        .prepare('DELETE FROM classroom_peer_nominations WHERE session_id = ?')
        .run(sessionId).changes;
      deleted.classroom_peer_rubric_dimensions = this.db
        .prepare('DELETE FROM classroom_peer_rubric_dimensions WHERE session_id = ?')
        .run(sessionId).changes;

      // 7. 课堂动态流
      deleted.classroom_feed = this.db
        .prepare('DELETE FROM classroom_feed WHERE session_id = ?')
        .run(sessionId).changes;

      // 8. 最后删除 classroom_sessions 本身
      deleted.classroom_sessions = this.db
        .prepare('DELETE FROM classroom_sessions WHERE id = ?')
        .run(sessionId).changes;
    });

    deleteTransaction();

    this.closeSessionRuntime?.(session.lesson_id);

    try {
      emitClassroomEvent(
        this.io,
        session.lesson_id,
        'classroom:session_deleted',
        {
          sessionId,
          lessonId: session.lesson_id,
        },
        { classId: session.class_id },
      );
    } catch {}

    return { deletedId: sessionId, deleted };
  }

  // ── IClassroomActivityCatalog Implementation ────────────────────────────

  public registerActivityProvider(owner: string, descriptor: QuickActivityDescriptor): void {
    this.activityProviders.set(`${owner}:${descriptor.id}`, descriptor);
  }

  public unregisterActivityProvider(owner: string, id: string): void {
    this.activityProviders.delete(`${owner}:${id}`);
  }

  public listActivityProviders(): QuickActivityDescriptor[] {
    return Array.from(this.activityProviders.values());
  }
}
