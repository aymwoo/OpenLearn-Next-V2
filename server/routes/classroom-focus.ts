/**
 * 课堂专注度 · 学生端焦点离开事件的路由（Issue IL7FHS）。
 *
 * 四个端点，职责刻意分开：
 *
 * 1. `GET  /api/classroom/sessions/:lessonId/focus-tracking`  学生端**先问再采**：
 *    返回当前会话是否处于授课中（enabled）、隐私告知与保留说明。客户端凭
 *    `enabled` 决定是否挂 blur / visibilitychange / pagehide 监听 —— 课前准备与
 *    结课阶段根本不监听，不做「采了再丢」的无谓上报。
 * 2. `POST /api/classroom/sessions/:lessonId/focus-events`     学生上报一次离开 / 返回。
 *    服务端门禁在 {@link ClassroomFocusService.recordEvent}：非授课中一律拒收。
 * 3. `GET  /api/classroom/sessions/:lessonId/focus-summary`    课节聚合快照（教师端实时
 *    面板与课后报告共用），同时是实时推送 payload 的同一份结构 —— 面板整块替换，
 *    不存在逐条追加导致的刷屏。
 * 4. `GET  /api/classroom/focus-events/semester`               学期整体记录，按学生 / 班级 /
 *    课节汇总；非管理员按 `accessibleClassIds` 收窄到自有班级。
 *
 * 实时推送走 `classroom:focus_changed`（只投教师房间 + 班级房间），载荷是上面的聚合
 * 快照，不含逐条事件流；插件侧通过内核事件 `classroom.student_focus_changed` 订阅
 * 单条事件（会进 `events` 审计表，可被重放/对账）。
 */
import type { Express, Request, Response } from 'express';
import type { Server } from 'socket.io';
import type { Database as BetterSqliteDatabase } from 'better-sqlite3';
import { requireAuth } from '../middleware/auth.js';
import { emitClassroomEvent } from '../presence.js';
import { CLASSROOM_EVENTS, publishClassroomEventDetached } from '../classroom-events.js';
import {
  accessibleClassIds,
  authorizeClass,
  authorizeClassroomControl,
  authorizeClassroomRead,
  isAdministrator,
  rejectUnless,
  studentActorId,
  type AccessSession,
} from '../services/class-access.js';
import {
  ClassroomFocusService,
  FOCUS_COLLECTION_STAGE,
  FOCUS_EVENT_TYPES,
  FOCUS_PRIVACY_NOTICE,
  FOCUS_RETENTION_NOTE,
  normalizeEventType,
  type FocusSemesterGroupBy,
} from '../services/classroom-focus-service.js';
import { sendSafeError } from '../utils/error-handler.js';

type RequestWithSession = Request & { session?: AccessSession | null };

export const CLASSROOM_FOCUS_CHANGED_EVENT = 'classroom:focus_changed';

export interface ClassroomFocusRouteDeps {
  db: BetterSqliteDatabase;
  io: Server | null;
  /** 可注入服务实例（单测），缺省按 db 新建。 */
  service?: ClassroomFocusService;
}

/** 查询参数里的毫秒时间戳；非法/空返回 null。 */
function parseTimestampParam(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.floor(value);
}

function parseGroupBy(raw: unknown): FocusSemesterGroupBy {
  if (raw === 'class' || raw === 'lesson') return raw;
  return 'student';
}

/**
 * 注册课堂专注度路由。
 */
export function registerClassroomFocusRoutes(app: Express, deps: ClassroomFocusRouteDeps): void {
  const { db, io } = deps;
  const service = deps.service ?? new ClassroomFocusService(db);

  /**
   * 采集开关 + 隐私告知。
   *
   * 学生只能看到「是否开启」与告知文案，看不到任何同学数据；教师端也从这里
   * 确认本课是否已进入授课中（面板据此显示「未开始采集」而不是空表格）。
   */
  app.get(
    '/api/classroom/sessions/:lessonId/focus-tracking',
    requireAuth('student', 'teacher', 'administrator'),
    (req: Request, res: Response) => {
      try {
        const { lessonId } = req.params;
        const decision = authorizeClassroomRead(db, (req as RequestWithSession).session, lessonId);
        if (rejectUnless(res, decision)) return;

        const session = service.findLatestSession(lessonId);
        res.json({
          success: true,
          lessonId,
          sessionId: session?.id ?? null,
          stage: session?.stage ?? null,
          enabled: session?.stage === FOCUS_COLLECTION_STAGE,
          collectionStage: FOCUS_COLLECTION_STAGE,
          eventTypes: [...FOCUS_EVENT_TYPES],
          privacyNotice: FOCUS_PRIVACY_NOTICE,
          retentionNote: FOCUS_RETENTION_NOTE,
        });
      } catch (e) {
        sendSafeError(res, e, 500);
      }
    },
  );

  /**
   * 学生上报一次焦点离开 / 返回。
   *
   * 非授课阶段、重复事件、无开区间可收口都用 `accepted: false` 正常返回 200 ——
   * 这些是**预期内的忽略**，不是客户端错误，用 4xx 只会让浏览器重试放大流量。
   */
  app.post('/api/classroom/sessions/:lessonId/focus-events', requireAuth('student'), (req: Request, res: Response) => {
    try {
      const { lessonId } = req.params;
      const session = (req as RequestWithSession).session;
      const studentId = studentActorId(session);
      if (!studentId) return res.status(403).json({ error: 'Forbidden' });

      // 学生在班校验：会话绑定班级时必须是该班学生，避免外班学生污染课节统计。
      const readDecision = authorizeClassroomRead(db, session, lessonId, {
        sessionRow: service.findTeachingSession(lessonId) ?? service.findLatestSession(lessonId),
      });
      if (!readDecision.ok) return res.status(readDecision.status).json({ error: readDecision.error });

      const body = (req.body ?? {}) as {
        eventType?: unknown;
        occurredAt?: unknown;
        studentName?: unknown;
      };
      const eventType = normalizeEventType(body.eventType);
      if (!eventType) return res.status(400).json({ error: 'Invalid eventType' });

      const result = service.recordEvent({
        lessonId,
        studentId,
        studentName: typeof body.studentName === 'string' ? body.studentName : null,
        eventType,
        occurredAt: typeof body.occurredAt === 'number' ? body.occurredAt : null,
      });

      if (result.accepted && result.eventId) {
        const snapshot = service.getLessonSummary(lessonId, { sessionId: result.sessionId ?? null });
        emitClassroomEvent(
          io,
          lessonId,
          CLASSROOM_FOCUS_CHANGED_EVENT,
          {
            lessonId,
            sessionId: result.sessionId ?? null,
            classId: snapshot.classId,
            totals: snapshot.totals,
            students: snapshot.students,
            updatedAt: snapshot.updatedAt,
          },
          { classId: snapshot.classId, staff: true },
        );
        // 插件可订阅的单条事件：只带定位与时间，不含任何屏幕内容。
        publishClassroomEventDetached(
          CLASSROOM_EVENTS.STUDENT_FOCUS_CHANGED,
          {
            lessonId,
            sessionId: result.sessionId ?? null,
            classId: snapshot.classId,
            studentId,
            eventType: result.eventType ?? null,
            occurredAt: result.occurredAt ?? null,
            returnedAt: result.returnedAt ?? null,
            durationMs: result.durationMs ?? null,
            phase: result.returnedAt == null ? 'left' : 'returned',
          },
          { source: 'classroom.focus' },
        );
      }

      res.json({
        success: true,
        accepted: result.accepted,
        reason: result.reason ?? null,
        sessionId: result.sessionId ?? null,
        eventId: result.eventId ?? null,
        studentAwayMs: result.studentAwayMs ?? 0,
      });
    } catch (e) {
      sendSafeError(res, e, 500);
    }
  });

  /** 课节聚合快照：教师端实时面板与课后报告卡共用。 */
  app.get(
    '/api/classroom/sessions/:lessonId/focus-summary',
    requireAuth('teacher', 'administrator'),
    (req: Request, res: Response) => {
      try {
        const { lessonId } = req.params;
        const sessionId =
          typeof req.query.sessionId === 'string' && req.query.sessionId.trim() ? req.query.sessionId.trim() : null;
        const decision = authorizeClassroomControl(db, (req as RequestWithSession).session, lessonId);
        if (rejectUnless(res, decision)) return;

        res.json({ success: true, ...service.getLessonSummary(lessonId, { sessionId }) });
      } catch (e) {
        sendSafeError(res, e, 500);
      }
    },
  );

  /**
   * 学期整体记录：按学生 / 班级 / 课节汇总。
   *
   * 归属收窄只用 `accessibleClassIds`（管理员 = null 不限制，教师 = 自有班级，
   * 其它角色不会走到这里）。显式传 `classId` 时再走一次对象级校验，
   * 避免「传别人班 id 就能读到别人班」。
   */
  app.get(
    '/api/classroom/focus-events/semester',
    requireAuth('teacher', 'administrator'),
    (req: Request, res: Response) => {
      try {
        const session = (req as RequestWithSession).session;
        const classId =
          typeof req.query.classId === 'string' && req.query.classId.trim() ? req.query.classId.trim() : null;
        if (classId) {
          const decision = authorizeClass(db, session, classId, 'staff');
          if (rejectUnless(res, decision)) return;
        }

        const allowedClassIds = isAdministrator(session) ? null : accessibleClassIds(db, session);

        res.json({
          success: true,
          ...service.getSemesterSummary({
            academicYear:
              typeof req.query.academicYear === 'string' && req.query.academicYear.trim()
                ? req.query.academicYear.trim()
                : null,
            classId,
            studentId:
              typeof req.query.studentId === 'string' && req.query.studentId.trim() ? req.query.studentId.trim() : null,
            lessonId:
              typeof req.query.lessonId === 'string' && req.query.lessonId.trim() ? req.query.lessonId.trim() : null,
            from: parseTimestampParam(req.query.from),
            to: parseTimestampParam(req.query.to),
            groupBy: parseGroupBy(req.query.groupBy),
            limit: Number(req.query.limit) || undefined,
            allowedClassIds,
          }),
        });
      } catch (e) {
        sendSafeError(res, e, 500);
      }
    },
  );
}
