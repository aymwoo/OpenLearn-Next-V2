/**
 * 课堂互动 · 活动运行入口（Issue IL1C2T）。
 *
 * 只做「把已有活动搬上大屏」的桥接：教师从 Cockpit 发起一次运行实例，
 * 学生走既有作答 API（学案带 runId；测评走既有课堂测评链路），大屏读聚合视图。
 *
 * 阶段 1 接入 survey；阶段 2 接入 discussion / form；阶段 3 接入 assessment。
 * 具体校验与聚合在各活动的 `ClassroomActivityHandler` 里，本路由不认识活动类型。
 */
import type { Express, Request, Response } from 'express';
import type { Server } from 'socket.io';
import type { Database as BetterSqliteDatabase } from 'better-sqlite3';
import { getActorId, requireAuth } from '../middleware/auth.js';
import type { ActivityRunService } from '../services/activity-run-service.js';
import type { ClassroomRuntimeService } from '../services/classroom-runtime-service.js';
import { authorizeClassroomControl, rejectUnless, type AccessSession } from '../services/class-access.js';
import {
  buildActivityRunView,
  listClassroomActivities,
  normalizeActivityId,
  readRunPayload,
  recordToRunRow,
  resolveClassroomActivityHandler,
} from '../services/classroom-activity-runs.js';
import { readRunWindow } from '../services/classroom-activity/handlers.js';
import { emitClassroomEvent } from '../presence.js';
import { invalidateClassroomReadCache } from '../utils/ttl-cache.js';
import { sendSafeError } from '../utils/error-handler.js';
import { CLASSROOM_EVENTS, publishClassroomEventDetached } from '../classroom-events.js';

export interface ClassroomActivityRunDeps {
  db: BetterSqliteDatabase;
  io: Server | null;
  classroomService: ClassroomRuntimeService;
  runService: ActivityRunService;
}

type RequestWithSession = Request & { session?: AccessSession | null };
type ClassroomSessionRef = { id?: string; class_id?: string | null } | null;

/** 限时时长：30s ~ 60min；缺省 null = 不限时，由教师手动结束。 */
const MIN_DURATION_SECONDS = 30;
const MAX_DURATION_SECONDS = 3600;
/** 同一运行最多保留的精选条目。 */
const MAX_CURATED_ITEMS = 12;

function normalizeDuration(raw: unknown): number | null | 'invalid' {
  if (raw == null || raw === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return 'invalid';
  if (value < MIN_DURATION_SECONDS || value > MAX_DURATION_SECONDS) return 'invalid';
  return value;
}

/** 运行卡片的引导语：问卷/填表取 description，讨论取 prompt。 */
function readActivityPrompt(configJson: string | null | undefined, activityType: string): string {
  if (!configJson) return '';
  try {
    const parsed = JSON.parse(configJson) as Record<string, unknown>;
    const key = activityType === 'discussion' ? 'prompt' : 'description';
    const value = parsed?.[key];
    return typeof value === 'string' ? value.trim().slice(0, 280) : '';
  } catch {
    return '';
  }
}

function readXueanActivityRow(db: BetterSqliteDatabase, localId: string, lessonId: string) {
  try {
    return db
      .prepare(
        'SELECT id, lesson_id, type, title, visible, config_json FROM lesson_activities WHERE id = ? AND lesson_id = ?',
      )
      .get(localId, lessonId) as
      | { id: string; lesson_id: string; type: string; title: string; visible: number; config_json: string | null }
      | undefined;
  } catch {
    return undefined;
  }
}

function readAssessmentTitle(db: BetterSqliteDatabase, assessmentId: string): string {
  try {
    const row = db.prepare('SELECT title FROM assessments WHERE id = ?').get(assessmentId) as
      { title?: string } | undefined;
    return row?.title ?? '';
  } catch {
    return '';
  }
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

        const normalized = normalizeActivityId(req.body?.activityId);
        if (!normalized) return res.status(400).json({ error: 'activityId is required' });
        const durationSeconds = normalizeDuration(req.body?.durationSeconds);
        if (durationSeconds === 'invalid') {
          return res.status(400).json({
            error: `durationSeconds must be an integer between ${MIN_DURATION_SECONDS} and ${MAX_DURATION_SECONDS}`,
          });
        }

        const teacherId = getActorId(req) || 'teacher';
        const session = (await classroomService.getOrCreateSession(lessonId, teacherId)) as ClassroomSessionRef;
        const classId = session?.class_id ?? null;

        // 解析处理器要按「学案活动自己的 type」而不是空前缀判断，否则讨论/填表
        // 会退到 xuean:generic 兜底而被拒。
        const xueanActivity =
          normalized.prefix === 'xuean' ? readXueanActivityRow(db, normalized.localId, lessonId) : undefined;
        if (normalized.prefix === 'xuean' && !xueanActivity) {
          return res.status(404).json({ error: 'Activity not found in this lesson' });
        }
        const declaredType = normalized.prefix === 'xuean' ? (xueanActivity?.type ?? '') : 'assessment';
        const handler = resolveClassroomActivityHandler(normalized.activityId, declaredType);
        if (!handler || !handler.runnable) {
          return res.status(400).json({ error: 'Activity type is not supported in classroom yet' });
        }
        const validation = handler.validateStart?.(db, {
          lessonId,
          classId,
          localId: normalized.localId,
          body: (req.body ?? {}) as Record<string, unknown>,
        });
        if (validation && !validation.ok) {
          return res.status(validation.status).json({ error: validation.error });
        }

        // 运行配置：类型/标题/引导语/测评投稿关联。这里只放配置与游标，不存逐人答案。
        let activityType = 'unknown';
        let activityTitle = '';
        let prompt = '';
        let assignmentId: string | null = null;
        if (normalized.prefix === 'xuean') {
          const activity = xueanActivity!;
          activityType = activity.type;
          activityTitle = activity.title;
          prompt = readActivityPrompt(activity.config_json, activity.type);
        } else {
          activityType = 'assessment';
          activityTitle = readAssessmentTitle(db, normalized.localId);
          const requested = typeof req.body?.assignmentId === 'string' ? req.body.assignmentId : '';
          assignmentId =
            requested ||
            ((
              db
                .prepare(
                  'SELECT id FROM assessment_assignments WHERE assessment_id = ? AND lesson_id = ? ORDER BY created_at DESC LIMIT 1',
                )
                .get(normalized.localId, lessonId) as { id?: string } | undefined
            )?.id ??
              null);
        }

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
            activityType,
            activityTitle,
            prompt,
            durationSeconds,
            ...(assignmentId ? { assignmentId } : {}),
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

  // 本课可选活动清单（Cockpit 发起面板）
  app.get(
    '/api/classroom/sessions/:lessonId/activity-catalog',
    requireAuth('teacher', 'administrator'),
    async (req: Request, res: Response) => {
      try {
        const { lessonId } = req.params;
        const control = controlDecision(req, lessonId);
        if (rejectUnless(res, control)) return;
        const session = (await classroomService.getOrCreateSession(
          lessonId,
          getActorId(req) || 'teacher',
        )) as ClassroomSessionRef;
        // 阶段 3：清单里也把「课堂快捷互动」（投票 / 抢答 / 签到 / 抽问）列出来。
        // 它们有不依赖学案内容的专用面板与作答链路，这里只做统一入口登记，
        // 点击后仍走原面板，不新增第二套发起路径。
        const commandBus = (await import('../../packages/core/kernel/index.js')).kernelContainer
          .commandBus as unknown as {
          hasHandler?: (t: string) => boolean;
        };
        const quickInteractions = [
          {
            key: 'quick-poll',
            activityType: 'quick_poll',
            title: '极速投票 / 抢答 / 签到 / 抽问',
            description: '沿用课堂快捷互动面板，结果由大屏实时汇总',
            commandType: 'vote.create',
            available: typeof commandBus?.hasHandler !== 'function' || commandBus.hasHandler('vote.create'),
          },
        ];
        res.json({
          activities: listClassroomActivities(db, { lessonId, classId: session?.class_id ?? null }),
          quickInteractions,
        });
      } catch (e: unknown) {
        sendSafeError(res, e, 500);
      }
    },
  );

  // 讨论「精选上屏」：把某条帖子去标识后推到大屏，并进 events 审计
  app.post(
    '/api/classroom/sessions/:lessonId/activity-runs/:runId/curate',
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

        const runRow = recordToRunRow(record);
        if (readRunWindow(runRow).expired) {
          return res.status(409).json({ error: 'Activity run has ended' });
        }

        const payload = readRunPayload(runRow);
        const handler = resolveClassroomActivityHandler(record.activityId, payload.activityType ?? '');
        if (!handler?.curate) {
          return res.status(400).json({ error: 'This activity does not support curating content' });
        }

        const postId = typeof req.body?.postId === 'string' ? req.body.postId.trim() : '';
        if (!postId) return res.status(400).json({ error: 'postId is required' });

        const result = handler.curate(db, runRow, { postId });
        if (!result.ok) return res.status(result.status).json({ error: result.error });

        const curated = [...(payload.curated ?? []).filter((item) => item.id !== result.item.id), result.item].slice(
          -MAX_CURATED_ITEMS,
        );
        runService.updatePayload(runId, { curated });
        const updated = runService.getRun(runId) ?? record;
        const view = buildActivityRunView(db, recordToRunRow(updated), { includeAggregate: true });

        // 审计：谁把哪条帖子推上了大屏（只记 postId，不记正文）
        publishClassroomEventDetached(
          CLASSROOM_EVENTS.ACTIVITY_CURATED,
          {
            lessonId,
            classId: record.classId,
            runId,
            activityId: record.activityId,
            postId: result.item.id,
            actorId: getActorId(req),
            occurredAt: Date.now(),
          },
          { source: 'server.classroom-activity', correlationId: runId },
        );
        emitClassroomEvent(io, lessonId, 'classroom:activity_run_updated', view, { classId: record.classId });
        invalidateClassroomReadCache(lessonId);

        res.json({ success: true, run: view });
      } catch (e: unknown) {
        sendSafeError(res, e, 500);
      }
    },
  );
}
