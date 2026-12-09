/**
 * 课堂互动 · 活动运行入口（Issue IL1C2T 阶段 1）。
 *
 * 只做「把已有学案活动搬上大屏」的桥接：教师从 Cockpit 发起一次运行实例，
 * 学生走既有作答 API（带 runId），大屏读聚合视图。本阶段仅接入 `survey`。
 */
import type { Express, Request, Response } from 'express';
import type { Server } from 'socket.io';
import type { Database as BetterSqliteDatabase } from 'better-sqlite3';
import { getActorId, requireAuth } from '../middleware/auth.js';
import type { ActivityRunService } from '../services/activity-run-service.js';
import type { ClassroomRuntimeService } from '../services/classroom-runtime-service.js';
import { authorizeClassroomControl, rejectUnless, type AccessSession } from '../services/class-access.js';
import { buildActivityRunView, normalizeXueanActivityId, recordToRunRow } from '../services/classroom-activity-runs.js';
import { emitClassroomEvent } from '../presence.js';
import { invalidateClassroomReadCache } from '../utils/ttl-cache.js';
import { sendSafeError } from '../utils/error-handler.js';

export interface ClassroomActivityRunDeps {
  db: BetterSqliteDatabase;
  io: Server | null;
  classroomService: ClassroomRuntimeService;
  runService: ActivityRunService;
}

type RequestWithSession = Request & { session?: AccessSession | null };
type ClassroomSessionRef = { id?: string; class_id?: string | null } | null;

/** 阶段 1 只开放 survey；其余活动类型在阶段 2/3 逐个接入同一协议。 */
const SUPPORTED_ACTIVITY_TYPES = new Set(['survey']);

/** 限时时长：30s ~ 60min；缺省 null = 不限时，由教师手动结束。 */
const MIN_DURATION_SECONDS = 30;
const MAX_DURATION_SECONDS = 3600;

function normalizeDuration(raw: unknown): number | null | 'invalid' {
  if (raw == null || raw === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return 'invalid';
  if (value < MIN_DURATION_SECONDS || value > MAX_DURATION_SECONDS) return 'invalid';
  return value;
}

export function registerClassroomActivityRunRoutes(app: Express, deps: ClassroomActivityRunDeps): void {
  const { db, io, classroomService, runService } = deps;

  const controlDecision = (req: Request, lessonId: string) =>
    authorizeClassroomControl(db, (req as RequestWithSession).session, lessonId, { actorId: getActorId(req) });

  // 教师从 Cockpit 发起一次活动运行
  app.post(
    '/api/classroom/sessions/:lessonId/activity-runs',
    requireAuth('teacher', 'administrator'),
    async (req: Request, res: Response) => {
      try {
        const { lessonId } = req.params;
        const control = controlDecision(req, lessonId);
        if (rejectUnless(res, control)) return;

        const normalized = normalizeXueanActivityId(req.body?.activityId);
        if (!normalized) return res.status(400).json({ error: 'activityId is required' });
        const durationSeconds = normalizeDuration(req.body?.durationSeconds);
        if (durationSeconds === 'invalid') {
          return res.status(400).json({
            error: `durationSeconds must be an integer between ${MIN_DURATION_SECONDS} and ${MAX_DURATION_SECONDS}`,
          });
        }

        const activity = db
          .prepare('SELECT id, lesson_id, type, title, visible FROM lesson_activities WHERE id = ? AND lesson_id = ?')
          .get(normalized.localId, lessonId) as
          { id: string; lesson_id: string; type: string; title: string; visible: number } | undefined;
        if (!activity) return res.status(404).json({ error: 'Activity not found in this lesson' });
        if (!SUPPORTED_ACTIVITY_TYPES.has(activity.type)) {
          return res.status(400).json({ error: `Activity type "${activity.type}" is not supported yet` });
        }
        if (Number(activity.visible) !== 1) {
          return res.status(400).json({ error: 'Activity is not published' });
        }

        const teacherId = getActorId(req) || 'teacher';
        const session = (await classroomService.getOrCreateSession(lessonId, teacherId)) as ClassroomSessionRef;
        const classId = session?.class_id ?? null;

        // 同一课节同时只保留一次运行：先结束旧实例，避免大屏上出现两张活动卡
        for (const previous of runService.findActiveByLesson(lessonId)) {
          runService.finishRun(previous.runId, { raw: { reason: 'superseded' } });
        }

        const record = runService.startForActivity({
          activityId: normalized.activityId,
          lessonId,
          classId,
          actorId: teacherId,
          payload: {
            activityType: activity.type,
            activityTitle: activity.title,
            durationSeconds,
            startedFrom: 'classroom-cockpit',
          },
        });

        const view = buildActivityRunView(db, recordToRunRow(record), { includeAggregate: true });
        emitClassroomEvent(io, lessonId, 'classroom:activity_run_started', view, { classId });
        invalidateClassroomReadCache(lessonId, session?.id);

        res.json({ success: true, run: view });
      } catch (e: unknown) {
        sendSafeError(res, e, 500);
      }
    },
  );

  // 教师手动结束运行
  app.post(
    '/api/classroom/sessions/:lessonId/activity-runs/:runId/finish',
    requireAuth('teacher', 'administrator'),
    (req: Request, res: Response) => {
      try {
        const { lessonId, runId } = req.params;
        const control = controlDecision(req, lessonId);
        if (rejectUnless(res, control)) return;

        const record = runService.getRun(runId);
        if (!record) return res.status(404).json({ error: 'Activity run not found' });
        if (record.lessonId && record.lessonId !== lessonId) {
          return res.status(403).json({ error: 'Activity run does not belong to this lesson' });
        }

        const finished = runService.finishRun(runId, { raw: { reason: 'teacher-finished' } });
        const view = buildActivityRunView(db, recordToRunRow(finished ?? record), { includeAggregate: true });
        emitClassroomEvent(io, lessonId, 'classroom:activity_run_finished', view, {
          classId: record.classId,
        });
        invalidateClassroomReadCache(lessonId);

        res.json({ success: true, aggregate: view });
      } catch (e: unknown) {
        sendSafeError(res, e, 500);
      }
    },
  );
}
