/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 统一答题通道 · 只读路由（阶段 1）。
 *
 * 阶段 1 只开放读接口，且表初始为空 —— 任何真实 id 都会得到 404，
 * 因此不会与既有 6 条答题通道产生任何行为交叉（写接口在阶段 3 起逐步打开）。
 *
 * 端点在计划 §5.2 中的定位：
 * - `GET /api/answer-activities/:activityId`（学生版不含答案键，本层 DTO 就没有该字段）；
 * - `GET /api/answer-sessions/:sessionId`（本人 / 班级 staff 只读）；
 * - `GET /api/answer-sessions/:sessionId/events`（append-only 流水，断线补齐）。
 *
 * 错误码与 HTTP 状态的映射见 `answer-contract` 的 `ANSWER_ERROR_STATUS`；
 * 这里只把「鉴权 / 不存在」两类错误直接落到响应，其余异常走 `sendSafeError`。
 */
import type { Request, Response } from 'express';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import {
  ANSWER_ERROR_CODES,
  isAnswerSourceType,
  parseAnswerSessionId,
} from '../../packages/core/answer-contract/index.js';
import { requireScopedAuth } from '../middleware/data-scope.js';
import { requireAuth } from '../middleware/auth.js';
import type { ServerContext } from '../context.js';
import { sendSafeError } from '../utils/error-handler.js';
import {
  answerActorFromSession,
  applyAnswerRevealPolicyFor,
  authorizeAnswerActivityRead,
  authorizeAnswerActivityStaff,
  authorizeAnswerSessionActor,
  projectAnswerActivityFor,
  projectAnswerSessionFor,
} from '../services/answer/answer-access.js';
import {
  getAnswerActivity,
  getAnswerActivityBySource,
  getAnswerSession,
  listAnswerEvents,
  listAnswerItems,
  listAnswerResponses,
} from '../services/answer/answer-service.js';
import { isAnswerReconcileSource, reconcileAnswerChannel } from '../services/answer/answer-reconcile.js';
import { backfillAnswerChannel } from '../services/answer/answer-backfill.js';
import {
  buildAnswerActivitySummary,
  listAnswerSubmissions,
  renderAnswerSubmissionsCsv,
} from '../services/answer/answer-read.js';
import {
  createPluginAnswerActivity,
  listPluginAnswerTypeMeta,
  pluginsEnabled,
  registerAnswerPluginCommands,
  startPluginAnswerSession,
  submitPluginAnswerSession,
} from '../services/answer/answer-plugin.js';
import {
  ensureProjectedAnswerActivity,
  isAnswerProjectionSource,
  readProjectedAnswerSession,
} from '../services/answer/answer-projection.js';
import { authorizeLessonStaff } from '../services/class-access.js';
import { answerTypeRegistry } from '../services/answer/answer-type-registry.js';
import { resolveAnswerChannelPolicy, type RuntimePolicyDbLike } from '../services/runtime-policies.js';
import { snapshotAnswerChannelMetrics } from '../services/answer/answer-metrics.js';

function sendAnswerError(res: Response, status: number, code: string, error = code): void {
  res.status(status).json({ success: false, code, error });
}

/** 教师端只拿自己可配置的 schema；注册表本身不向学生暴露。 */
function teacherSchemaOf(type: string): Record<string, unknown> | undefined {
  const provider = answerTypeRegistry.get(type);
  return provider ? (provider.teacherConfigSchema as Record<string, unknown>) : undefined;
}

/**
 * 统一读面总闸：`answerChannel.read` 不为 `unified` 时，阶段 3 新增的教师读接口
 * 统一返回 404（而不是 403）—— 开关关闭时这些端点「看起来不存在」，
 * 前端不会因为探测它们而出现权限错误提示。回滚只需把 read 改回 legacy。
 */
function unifiedReadEnabled(db: RuntimePolicyDbLike): boolean {
  try {
    return resolveAnswerChannelPolicy(db).read === 'unified';
  } catch {
    return false;
  }
}

export function registerAnswerRoutes(ctx: ServerContext): void {
  const { app } = ctx;
  const db = kernelContainer.db;

  // 插件题型注册命令（`answer.type.register` + `answer:type:register`）；重复调用安全。
  registerAnswerPluginCommands();

  // ── 插件扩展面（阶段 5）：渲染器目录 / 活动创建 / 开卷 / 交卷 ────────
  // 全部要求 `answerChannel.plugins=true`，关闭时 404（默认行为不变）。
  app.get('/api/answer-renderers', requireScopedAuth('authenticated'), (req: Request, res: Response) => {
    try {
      if (!pluginsEnabled(db)) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Plugins disabled');
      const actor = answerActorFromSession((req as any).session);
      if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
      const builtins = [
        { type: 'poll', kind: 'builtin', title: '投票' },
        { type: 'exit_ticket', kind: 'builtin', title: '结课通票' },
        { type: 'quiz', kind: 'builtin', title: '随堂测' },
      ];
      const plugins = listPluginAnswerTypeMeta().map((meta) => ({
        type: meta.type,
        kind: 'plugin',
        title: meta.title,
        studentRendererUrl: meta.studentRendererUrl,
        // 教师配置 schema 只给教师 / 管理员；学生只拿渲染入口。
        teacherConfigSchema:
          actor.kind === 'teacher' || actor.kind === 'admin' ? teacherSchemaOf(meta.type) : undefined,
      }));
      res.json({ success: true, renderers: [...builtins, ...plugins] });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  app.post('/api/answer-activities/plugin', requireScopedAuth('authenticated'), (req: Request, res: Response) => {
    try {
      if (!pluginsEnabled(db)) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Plugins disabled');
      const actor = answerActorFromSession((req as any).session);
      if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
      const body = req.body || {};
      const lessonId = typeof body.lessonId === 'string' ? body.lessonId.trim() : '';
      if (!lessonId) return sendAnswerError(res, 400, ANSWER_ERROR_CODES.INVALID_RESPONSE, 'lessonId required');
      if (actor.kind === 'teacher') {
        const decision = authorizeLessonStaff(db, actor.session, lessonId);
        if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);
      } else if (actor.kind !== 'admin') {
        return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
      }
      const created = createPluginAnswerActivity(db, {
        type: String(body.type || ''),
        title: String(body.title || ''),
        lessonId,
        classId: typeof body.classId === 'string' ? body.classId : null,
        config: body.config,
        identityMode: body.identityMode === 'anonymous' ? 'anonymous' : 'named',
        revealPolicy: body.revealPolicy,
      });
      if (!created.ok) return sendAnswerError(res, created.status, created.code);
      res.status(201).json({ success: true, ...created.value });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  app.post(
    '/api/answer-activities/:activityId/sessions',
    requireScopedAuth('authenticated'),
    (req: Request, res: Response) => {
      try {
        if (!pluginsEnabled(db)) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Plugins disabled');
        const actor = answerActorFromSession((req as any).session);
        if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
        if (actor.kind !== 'student' || !actor.studentId) {
          return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
        }
        const started = startPluginAnswerSession(db, String(req.params.activityId || ''), actor.studentId);
        if (!started.ok) return sendAnswerError(res, started.status, started.code);
        res.status(started.value.created ? 201 : 200).json({
          success: true,
          sessionId: started.value.sessionId,
          created: started.value.created,
        });
      } catch (e: any) {
        sendSafeError(res, e, 500);
      }
    },
  );

  app.post(
    '/api/answer-sessions/:sessionId/submit',
    requireScopedAuth('authenticated'),
    (req: Request, res: Response) => {
      try {
        if (!pluginsEnabled(db)) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Plugins disabled');
        const actor = answerActorFromSession((req as any).session);
        if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
        if (actor.kind !== 'student' || !actor.studentId) {
          return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
        }
        const body = req.body || {};
        const responses = Array.isArray(body.responses) ? body.responses : [];
        const normalized = responses
          .filter((row: any) => row && typeof row.itemKey === 'string')
          .map((row: any) => ({ itemKey: String(row.itemKey), response: row.response }));
        if (normalized.length === 0) {
          return sendAnswerError(res, 400, ANSWER_ERROR_CODES.INVALID_RESPONSE, 'responses required');
        }
        const submitted = submitPluginAnswerSession(db, {
          sessionId: String(req.params.sessionId || ''),
          studentId: actor.studentId,
          responses: normalized,
          actorId: actor.userId,
        });
        if (!submitted.ok) return sendAnswerError(res, submitted.status, submitted.code);
        res.json({ success: true, ...submitted.value });
      } catch (e: any) {
        sendSafeError(res, e, 500);
      }
    },
  );

  // ── 按旧通道主键定位活动（前端从旧数据映射到统一读面用） ───────────
  // 必须注册在 `/:activityId` 之前，否则 `by-source` 会被当成 activityId。
  app.get(
    '/api/answer-activities/by-source/:sourceType/:sourceId',
    requireScopedAuth('authenticated'),
    (req: Request, res: Response) => {
      try {
        if (!unifiedReadEnabled(db)) {
          return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Unified read path is disabled');
        }
        const sourceType = String(req.params.sourceType || '');
        if (!isAnswerSourceType(sourceType)) {
          return sendAnswerError(res, 400, ANSWER_ERROR_CODES.INVALID_RESPONSE, 'Unsupported answer source');
        }
        const sourceId = String(req.params.sourceId || '');
        // 投影来源（抢答 / 测评 / 学案 / 课件 / 作业）旧表是事实源：首次读时幂等登记绑定。
        const activity =
          getAnswerActivityBySource(db, sourceType, sourceId) ??
          (isAnswerProjectionSource(sourceType) ? ensureProjectedAnswerActivity(db, sourceType, sourceId) : null);
        if (!activity) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer activity not found');

        const actor = answerActorFromSession((req as any).session);
        if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
        const decision = authorizeAnswerActivityRead(db, actor, activity);
        if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);

        res.json({ success: true, activity: projectAnswerActivityFor(actor, activity) });
      } catch (e: any) {
        sendSafeError(res, e, 500);
      }
    },
  );

  // ── 活动描述 ──────────────────────────────────────────────────────
  app.get('/api/answer-activities/:activityId', requireScopedAuth('authenticated'), (req: Request, res: Response) => {
    try {
      const activity = getAnswerActivity(db, String(req.params.activityId || ''));
      if (!activity) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer activity not found');

      const actor = answerActorFromSession((req as any).session);
      if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);

      const decision = authorizeAnswerActivityRead(db, actor, activity);
      if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);

      res.json({ success: true, activity: projectAnswerActivityFor(actor, activity) });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  // ── 教师读面：summary / submissions / export（阶段 3/4） ────────────
  //
  // authoritative 三通道直接读 `answer_*`；投影来源（抢答 / 测评 / 学案 /
  // 课件 / 作业）由适配器实时翻译旧表。`answerChannel.read=legacy` 时整组 404
  // （可回滚；不额外转调旧读逻辑）。
  app.get('/api/answer-activities/:activityId/summary', requireScopedAuth('class-staff'), (req, res) => {
    try {
      if (!unifiedReadEnabled(db)) {
        return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Unified read path is disabled');
      }
      const activity = getAnswerActivity(db, String(req.params.activityId || ''));
      if (!activity) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer activity not found');

      const actor = answerActorFromSession((req as any).session);
      if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
      const decision = authorizeAnswerActivityStaff(db, actor, activity);
      if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);

      res.json({ success: true, summary: buildAnswerActivitySummary(db, activity) });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  app.get('/api/answer-activities/:activityId/submissions', requireScopedAuth('class-staff'), (req, res) => {
    try {
      if (!unifiedReadEnabled(db)) {
        return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Unified read path is disabled');
      }
      const activity = getAnswerActivity(db, String(req.params.activityId || ''));
      if (!activity) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer activity not found');

      const actor = answerActorFromSession((req as any).session);
      if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
      const decision = authorizeAnswerActivityStaff(db, actor, activity);
      if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);

      res.json({
        success: true,
        activity: projectAnswerActivityFor(actor, activity),
        submissions: listAnswerSubmissions(db, activity),
      });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  app.get('/api/answer-activities/:activityId/export', requireScopedAuth('class-staff'), (req, res) => {
    try {
      if (!unifiedReadEnabled(db)) {
        return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Unified read path is disabled');
      }
      const activity = getAnswerActivity(db, String(req.params.activityId || ''));
      if (!activity) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer activity not found');

      const actor = answerActorFromSession((req as any).session);
      if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);
      const decision = authorizeAnswerActivityStaff(db, actor, activity);
      if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);

      const format = String(req.query.format ?? 'csv').toLowerCase();
      if (format !== 'csv') {
        return sendAnswerError(res, 400, ANSWER_ERROR_CODES.INVALID_RESPONSE, 'Only csv export is supported');
      }
      const csv = renderAnswerSubmissionsCsv(activity, listAnswerSubmissions(db, activity));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="answer-${activity.id}.csv"`);
      res.send(csv);
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  // ── 会话详情（本人 / 班级 staff 只读） ────────────────────────────
  app.get('/api/answer-sessions/:sessionId', requireScopedAuth('self'), (req: Request, res: Response) => {
    try {
      const sessionId = String(req.params.sessionId || '');
      const parsed = parseAnswerSessionId(sessionId);
      if (!parsed) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer session not found');

      const actor = answerActorFromSession((req as any).session);
      if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);

      // 投影会话（`proj:<sourceType>:<nativeId>`）只读：旧表实时翻译，
      // 受 `answerChannel.read` 总闸控制（legacy 时整组 404，与教师读面一致）。
      if (parsed.kind === 'projected') {
        if (!unifiedReadEnabled(db) || !isAnswerProjectionSource(parsed.sourceType)) {
          return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer session not found');
        }
        const projected = readProjectedAnswerSession(db, parsed.sourceType, parsed.nativeId);
        if (!projected) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer session not found');

        const decision = authorizeAnswerSessionActor(db, actor, projected.session, projected.activity);
        if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);

        const view = applyAnswerRevealPolicyFor(actor, projected.activity, projected.session, projected.responses);
        return res.json({
          success: true,
          projected: true,
          session: projectAnswerSessionFor(actor, view.session, projected.activity),
          items: [],
          responses: view.responses,
        });
      }

      const session = getAnswerSession(db, sessionId);
      if (!session) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer session not found');
      const activity = getAnswerActivity(db, session.activityId);
      if (!activity) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer activity not found');

      const decision = authorizeAnswerSessionActor(db, actor, session, activity);
      if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);

      // 提交后可见性：`reveal_policy.afterSubmit` 决定学生能否看到分数 / 逐题对错
      // （none / score / answer_index 三态）；教师与管理员始终看全量。
      const view = applyAnswerRevealPolicyFor(actor, activity, session, listAnswerResponses(db, session.id));

      res.json({
        success: true,
        session: projectAnswerSessionFor(actor, view.session, activity),
        items: listAnswerItems(db, activity.id),
        responses: view.responses,
      });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  // ── 会话事件流水（append-only，断线补齐） ─────────────────────────
  app.get('/api/answer-sessions/:sessionId/events', requireScopedAuth('self'), (req: Request, res: Response) => {
    try {
      const sessionId = String(req.params.sessionId || '');
      const parsed = parseAnswerSessionId(sessionId);
      if (!parsed || parsed.kind !== 'native') {
        return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer session not found');
      }

      const session = getAnswerSession(db, sessionId);
      if (!session) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer session not found');
      const activity = getAnswerActivity(db, session.activityId);
      if (!activity) return sendAnswerError(res, 404, ANSWER_ERROR_CODES.NOT_FOUND, 'Answer activity not found');

      const actor = answerActorFromSession((req as any).session);
      if (!actor) return sendAnswerError(res, 403, ANSWER_ERROR_CODES.FORBIDDEN);

      const decision = authorizeAnswerSessionActor(db, actor, session, activity);
      if (!decision.ok) return sendAnswerError(res, decision.status, ANSWER_ERROR_CODES.FORBIDDEN, decision.error);

      const rawAfterSeq = req.query.afterSeq;
      const afterSeq =
        typeof rawAfterSeq === 'string' && rawAfterSeq.trim() !== '' && Number.isFinite(Number(rawAfterSeq))
          ? Number(rawAfterSeq)
          : undefined;

      res.json({
        success: true,
        events: listAnswerEvents(db, activity.id, { sessionId: session.id, afterSeq }),
      });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  // ── 影子双写对账（阶段 2，仅管理员） ──────────────────────────────
  //
  // 只读：逐条比对新表是否忠实镜像旧表，返回差异明细供灰度期间判断能否切读。
  // 范围限定在投票 / 通票 / 白板随堂测三条通道；其它 source 返回 400。
  app.get('/api/admin/answer-channel/reconcile', requireAuth('administrator'), (req: Request, res: Response) => {
    try {
      const source = String(req.query.source ?? '').trim();
      if (!isAnswerReconcileSource(source)) {
        return res.status(400).json({
          success: false,
          error: `source 必须是 ${['poll', 'exit_ticket', 'whiteboard_quiz'].join('、')} 之一`,
        });
      }

      const lessonId =
        typeof req.query.lessonId === 'string' && req.query.lessonId.trim() ? req.query.lessonId.trim() : null;
      const sourceId =
        typeof req.query.sourceId === 'string' && req.query.sourceId.trim() ? req.query.sourceId.trim() : null;
      const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : NaN;

      const report = reconcileAnswerChannel(db, {
        source,
        lessonId,
        sourceId,
        limit: Number.isFinite(rawLimit) ? rawLimit : undefined,
      });

      res.json({ success: true, report });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  // ── 补数 + 对账（阶段 3，仅管理员） ────────────────────────────────
  //
  // `apply=false`（默认）等价于 GET 只读对账；`apply=true` 先把旧表已有作答
  // 幂等补写成新表会话/响应（匿名口径见 answer-backfill.ts 顶部注释），
  // 再立刻对账，返回「补了多少 + 是否收敛」。
  app.post('/api/admin/answer-channel/reconcile', requireAuth('administrator'), (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const source = String(body.source ?? '').trim();
      if (!isAnswerReconcileSource(source)) {
        return res.status(400).json({
          success: false,
          error: `source 必须是 ${['poll', 'exit_ticket', 'whiteboard_quiz'].join('、')} 之一`,
        });
      }

      const lessonId = typeof body.lessonId === 'string' && body.lessonId.trim() ? body.lessonId.trim() : null;
      const sourceId = typeof body.sourceId === 'string' && body.sourceId.trim() ? body.sourceId.trim() : null;
      const rawLimit = typeof body.limit === 'number' ? body.limit : NaN;
      const apply = body.apply === true;

      const backfill = apply ? backfillAnswerChannel(db, { source, lessonId, sourceId }) : null;
      const report = reconcileAnswerChannel(db, {
        source,
        lessonId,
        sourceId,
        limit: Number.isFinite(rawLimit) ? rawLimit : undefined,
      });

      res.json({ success: true, applied: apply, backfill, report });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });

  // ── 答题通道健康检查（阶段 3，仅管理员） ──────────────────────────
  // 聚合 `answer_shadow_diff_total{source,kind}` / `answer_event_publish_total{type}`
  // 与当前生效策略，便于灰度期判断能否切读。
  app.get('/api/admin/answer-channel/health', requireAuth('administrator'), (_req: Request, res: Response) => {
    try {
      const policy = resolveAnswerChannelPolicy(db);
      res.json({
        success: true,
        generatedAt: Date.now(),
        policy: {
          mode: policy.mode,
          read: policy.read,
          events: policy.events,
          plugins: policy.plugins,
          configSource: policy.configSource,
          sources: policy.sources,
        },
        metrics: snapshotAnswerChannelMetrics(),
      });
    } catch (e: any) {
      sendSafeError(res, e, 500);
    }
  });
}
