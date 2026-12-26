/**
 * 统一答题通道 · 插件扩展（阶段 5）。
 *
 * 只做三件事：
 * 1. **注册路径**：内核命令 `answer.type.register`（能力 `answer:type:register`）把插件的
 *    声明式题型写入 `AnswerTypeRegistry`；插件不拿 DB 句柄、不传函数，worker 模式同样可用；
 * 2. **活动创建**：教师按已注册题型创建 `mode='authoritative'` 的活动与题目（答案键只落
 *    `answer_items.answer_key_json`，不进入任何 DTO）；
 * 3. **作答与判分**：学生开卷 / 交卷只走本模块；插件参与判分的唯一入口是 `grade()`，
 *    宿主裁剪其返回值并写分，插件本身没有写分能力。
 *
 * 开关：所有入口都要求 `answerChannel.plugins=true`；开关关闭时路由 404，默认行为不变。
 */
import type Database from 'better-sqlite3';
import { v7 as uuidv7 } from 'uuid';
import {
  makeAnswerActivityId,
  makeAnswerItemId,
  parseAnswerRevealPolicy,
  type AnswerActivityDto,
  type AnswerIdentityMode,
  type AnswerRevealPolicy,
} from '../../../packages/core/answer-contract/index.js';
import { recordSecurityAudit } from '../../../packages/core/observability/audit-log.js';
import { kernelContainer } from '../../../packages/core/kernel/index.js';
import {
  ANSWER_TYPE_REGISTER_CAPABILITY,
  answerTypeRegistry,
  createDeclarativeAnswerTypeProvider,
  isCompilableJsonSchema,
  type DeclarativeAnswerTypeSpec,
} from './answer-type-registry.js';
import {
  getAnswerActivity,
  listAnswerItems,
  startAnswerSession,
  submitAnswerSession,
  type AnswerServiceResult,
} from './answer-service.js';
import { resolveAnswerChannelPolicy, type RuntimePolicyDbLike } from '../runtime-policies.js';

export const ANSWER_TYPE_REGISTER_COMMAND = 'answer.type.register';

/** 单次注册允许的题目上限与载荷上限（防止插件把主键表撑爆）。 */
export const MAX_PLUGIN_ANSWER_ITEMS = 32;
export const MAX_PLUGIN_ANSWER_SPEC_BYTES = 256 * 1024;

export interface PluginAnswerTypeMeta {
  readonly type: string;
  readonly title: string;
  readonly studentRendererUrl: string | null;
  readonly pluginId: string;
}

const pluginTypeMeta = new Map<string, PluginAnswerTypeMeta>();

export function listPluginAnswerTypeMeta(): PluginAnswerTypeMeta[] {
  return Array.from(pluginTypeMeta.values());
}

export function getPluginAnswerTypeMeta(type: string): PluginAnswerTypeMeta | null {
  return pluginTypeMeta.get(type) ?? null;
}

function commandError(message: string, status: number, code: string): Error & { status: number; code: string } {
  const error = new Error(message) as Error & { status: number; code: string };
  error.status = status;
  error.code = code;
  return error;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function manifestIdFromActor(actorId: string | null | undefined): string | null {
  const raw = String(actorId ?? '');
  if (!raw.startsWith('plugin:')) return null;
  const id = raw.slice('plugin:'.length).trim();
  return id || null;
}

function normalizeRendererUrl(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') throw commandError('studentRendererUrl must be a string', 400, 'ANSWER_TYPE_INVALID');
  const url = raw.trim();
  if (!url.startsWith('/') || url.startsWith('//')) {
    throw commandError('studentRendererUrl must be a site-relative path', 400, 'ANSWER_TYPE_INVALID');
  }
  return url;
}

/** 归一化并校验插件提交的声明式题型；任何越界都返回 400，不落注册表。 */
export function normalizeDeclarativeAnswerTypeSpec(raw: unknown): DeclarativeAnswerTypeSpec {
  if (!isPlainObject(raw)) throw commandError('spec must be an object', 400, 'ANSWER_TYPE_INVALID');
  const type = typeof raw.type === 'string' ? raw.type.trim() : '';
  if (!/^plugin:[A-Za-z0-9_.@-]+:[A-Za-z0-9_.-]+$/.test(type)) {
    throw commandError('type must look like plugin:<manifestId>:<localType>', 400, 'ANSWER_TYPE_INVALID');
  }
  const bytes = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  if (bytes > MAX_PLUGIN_ANSWER_SPEC_BYTES) {
    throw commandError(`spec exceeds ${MAX_PLUGIN_ANSWER_SPEC_BYTES} bytes`, 400, 'ANSWER_TYPE_INVALID');
  }
  if (!isCompilableJsonSchema(raw.teacherConfigSchema)) {
    throw commandError('teacherConfigSchema is not a compilable JSON Schema', 400, 'ANSWER_TYPE_INVALID');
  }
  if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > MAX_PLUGIN_ANSWER_ITEMS) {
    throw commandError(`items must contain 1-${MAX_PLUGIN_ANSWER_ITEMS} entries`, 400, 'ANSWER_TYPE_INVALID');
  }
  const seen = new Set<string>();
  const items = raw.items.map((entry) => {
    if (!isPlainObject(entry)) throw commandError('item must be an object', 400, 'ANSWER_TYPE_INVALID');
    const itemKey = typeof entry.itemKey === 'string' ? entry.itemKey.trim() : '';
    if (!itemKey || itemKey.length > 64) {
      throw commandError('itemKey must be 1-64 characters', 400, 'ANSWER_TYPE_INVALID');
    }
    if (seen.has(itemKey)) throw commandError(`duplicate itemKey: ${itemKey}`, 400, 'ANSWER_TYPE_INVALID');
    seen.add(itemKey);
    const itemType = typeof entry.type === 'string' && entry.type.trim() ? entry.type.trim() : 'choice';
    const maxScore = entry.maxScore === undefined ? 1 : Number(entry.maxScore);
    if (!Number.isFinite(maxScore) || maxScore < 0 || maxScore > 1000) {
      throw commandError('maxScore must be within 0-1000', 400, 'ANSWER_TYPE_INVALID');
    }
    return { itemKey, type: itemType, payload: entry.payload, answerKey: entry.answerKey, maxScore };
  });
  const grading = isPlainObject(raw.grading) ? raw.grading : {};
  const mode = grading.mode === 'manual' ? 'manual' : 'exact';
  return {
    type,
    version: Number.isFinite(Number(raw.version)) ? Number(raw.version) : 1,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : type,
    teacherConfigSchema: raw.teacherConfigSchema as Record<string, unknown>,
    studentRendererUrl: normalizeRendererUrl(raw.studentRendererUrl),
    items,
    grading: { mode },
  };
}

/** 注册内核命令；重复注册（热重载 / 多入口）时静默跳过。 */
export function registerAnswerPluginCommands(): void {
  const { actionRegistry, commandBus } = kernelContainer;
  try {
    actionRegistry.register({
      id: 'core-answer-type-register',
      commandType: ANSWER_TYPE_REGISTER_COMMAND,
      description:
        '插件注册声明式答题题型。只允许 plugin:<manifestId>:<localType>，答案键仅存服务端，判分只经宿主 grade。',
      capabilityRequired: ANSWER_TYPE_REGISTER_CAPABILITY,
      exposeToAgent: false,
      inputSchema: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING' },
          version: { type: 'NUMBER' },
          title: { type: 'STRING' },
          teacherConfigSchema: { type: 'OBJECT' },
          studentRendererUrl: { type: 'STRING' },
          items: { type: 'ARRAY' },
          grading: { type: 'OBJECT' },
        },
        required: ['type', 'teacherConfigSchema', 'items'],
      },
    });
  } catch {
    /* already registered */
  }
  try {
    commandBus.registerHandler(ANSWER_TYPE_REGISTER_COMMAND, {
      execute: async (cmd: { payload?: unknown; actorId?: string | null }) => {
        const manifestId = manifestIdFromActor(cmd.actorId);
        if (!manifestId) {
          throw commandError('Only plugin actors may register answer types', 403, 'ANSWER_TYPE_FORBIDDEN');
        }
        const spec = normalizeDeclarativeAnswerTypeSpec(cmd.payload);
        if (!spec.type.startsWith(`plugin:${manifestId}:`)) {
          throw commandError('type must be prefixed with the calling plugin id', 403, 'ANSWER_TYPE_FORBIDDEN');
        }
        const result = answerTypeRegistry.register(createDeclarativeAnswerTypeProvider(spec), {
          id: manifestId,
          capabilitiesProposed: [ANSWER_TYPE_REGISTER_CAPABILITY],
        });
        if (!result.ok) {
          throw commandError(result.message, result.code === 'TYPE_EXISTS' ? 409 : 400, result.code);
        }
        pluginTypeMeta.set(spec.type, {
          type: spec.type,
          title: spec.title,
          studentRendererUrl: spec.studentRendererUrl ?? null,
          pluginId: manifestId,
        });
        recordSecurityAudit('answer.type.register', {
          pluginId: manifestId,
          type: spec.type,
          itemCount: spec.items.length,
          grading: spec.grading.mode,
        });
        return { ok: true, type: spec.type };
      },
    });
  } catch {
    /* already registered */
  }
}

export function pluginsEnabled(db: RuntimePolicyDbLike): boolean {
  try {
    return resolveAnswerChannelPolicy(db).plugins === true;
  } catch {
    return false;
  }
}

// ── 活动创建 ────────────────────────────────────────────────────────

export interface CreatePluginAnswerActivityInput {
  readonly type: string;
  readonly title: string;
  readonly lessonId: string;
  readonly classId?: string | null;
  readonly config?: unknown;
  readonly identityMode?: AnswerIdentityMode;
  readonly revealPolicy?: unknown;
}

export interface CreatedPluginAnswerActivity {
  readonly activity: AnswerActivityDto;
  readonly items: ReturnType<typeof listAnswerItems>;
}

/** 教师按已注册的插件题型创建活动；答案键只写 `answer_items.answer_key_json`。 */
export function createPluginAnswerActivity(
  db: Database.Database,
  input: CreatePluginAnswerActivityInput,
): AnswerServiceResult<CreatedPluginAnswerActivity> {
  const provider = answerTypeRegistry.get(input.type);
  if (!provider) return { ok: false, code: 'ANSWER_NOT_FOUND', status: 404 };
  const meta = pluginTypeMeta.get(input.type);
  const validated = provider.validateConfig(input.config ?? {});
  if (!validated.ok) return { ok: false, code: 'ANSWER_INVALID_RESPONSE', status: 400 };
  const builtItems = provider.buildItems(validated.config);
  if (builtItems.length === 0 || builtItems.length > MAX_PLUGIN_ANSWER_ITEMS) {
    return { ok: false, code: 'ANSWER_INVALID_RESPONSE', status: 400 };
  }

  const now = Date.now();
  const activityId = makeAnswerActivityId(uuidv7());
  const reveal: AnswerRevealPolicy = parseAnswerRevealPolicy(JSON.stringify(input.revealPolicy ?? {}));
  const title = input.title.trim();
  if (!title) return { ok: false, code: 'ANSWER_INVALID_RESPONSE', status: 400 };

  const run = db.transaction(() => {
    db.prepare(
      `INSERT INTO answer_activities
         (id, source_type, source_id, adapter, mode, lesson_id, class_id, classroom_session_id, run_id,
          title, status, identity_mode, grading_policy, submit_policy, reveal_policy_json, config_json,
          plugin_id, created_by, created_at, updated_at)
       VALUES (?, 'plugin', ?, 'plugin', 'authoritative', ?, ?, NULL, NULL, ?, 'open', ?, 'auto', 'replace', ?, ?, ?, NULL, ?, ?)`,
    ).run(
      activityId,
      `${input.type}:${activityId}`,
      input.lessonId,
      input.classId ?? null,
      title,
      input.identityMode === 'anonymous' ? 'anonymous' : 'named',
      JSON.stringify(reveal),
      JSON.stringify(validated.config),
      meta?.pluginId ?? input.type.split(':')[1] ?? null,
      now,
      now,
    );
    for (const item of builtItems) {
      db.prepare(
        `INSERT INTO answer_items
           (id, activity_id, item_key, ordinal, type, payload_json, answer_key_json, max_score, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        makeAnswerItemId(uuidv7()),
        activityId,
        item.itemKey,
        builtItems.indexOf(item),
        item.type,
        JSON.stringify(item.payload ?? null),
        item.answerKey === undefined ? null : JSON.stringify(item.answerKey),
        item.maxScore,
        now,
      );
    }
    return activityId;
  });

  const createdId = run();
  const activity = getAnswerActivity(db, createdId);
  if (!activity) return { ok: false, code: 'ANSWER_NOT_FOUND', status: 404 };
  recordSecurityAudit('answer.activity.plugin.create', {
    activityId,
    type: input.type,
    pluginId: activity.pluginId,
    lessonId: input.lessonId,
  });
  return { ok: true, value: { activity, items: listAnswerItems(db, activityId) } };
}

// ── 作答与判分 ──────────────────────────────────────────────────────

export interface PluginSubmissionEntry {
  readonly itemKey: string;
  readonly response: unknown;
}

export interface PluginSubmitResult {
  readonly sessionId: string;
  readonly status: string;
  readonly needsManualReview: boolean;
}

/**
 * 学生交卷：宿主校验身份 → 逐题调用插件 `grade()` → 写 `answer_responses` → 状态流转。
 *
 * 插件拿不到写分能力：分数只能由 `provider.grade()` 返回、由宿主落库；
 * `answerKey` 只在这一步从 DB 读出，不会进入响应或事件。
 */
export function submitPluginAnswerSession(
  db: Database.Database,
  input: {
    sessionId: string;
    studentId: string;
    responses: readonly PluginSubmissionEntry[];
    actorId?: string | null;
  },
): AnswerServiceResult<PluginSubmitResult> {
  const sessionRow = db.prepare('SELECT * FROM answer_sessions WHERE id = ?').get(input.sessionId) as
    { id: string; activity_id: string; student_id: string | null; status: string } | undefined;
  if (!sessionRow) return { ok: false, code: 'ANSWER_NOT_FOUND', status: 404 };
  if (sessionRow.student_id !== input.studentId) return { ok: false, code: 'ANSWER_FORBIDDEN', status: 403 };

  const activity = getAnswerActivity(db, sessionRow.activity_id);
  if (!activity || !activity.pluginId) return { ok: false, code: 'ANSWER_NOT_FOUND', status: 404 };

  const itemRows = db
    .prepare('SELECT item_key, type, payload_json, answer_key_json, max_score FROM answer_items WHERE activity_id = ?')
    .all(activity.id) as Array<{
    item_key: string;
    type: string;
    payload_json: string;
    answer_key_json: string | null;
    max_score: number;
  }>;
  const itemByKey = new Map(itemRows.map((row) => [row.item_key, row]));
  const seen = new Set<string>();
  for (const entry of input.responses) {
    if (!itemByKey.has(entry.itemKey)) return { ok: false, code: 'ANSWER_INVALID_RESPONSE', status: 400 };
    if (seen.has(entry.itemKey)) return { ok: false, code: 'ANSWER_INVALID_RESPONSE', status: 400 };
    seen.add(entry.itemKey);
  }

  const now = Date.now();
  // `source_id` 形如 `<pluginType>:<activityId>`；题型是判分 provider 的定位键
  // （题目自身的 `type` 只是渲染提示，不能拿来查注册表）。
  const answerType = activity.sourceId.slice(0, activity.sourceId.lastIndexOf(':'));
  const answerProvider = answerTypeRegistry.get(answerType);
  const run = db.transaction((): AnswerServiceResult<PluginSubmitResult> => {
    let totalScore = 0;
    let hasManual = false;
    // 覆盖式提交：先清掉本次未再提交的旧答案，避免重复交卷后分数与明细不一致。
    db.prepare('DELETE FROM answer_responses WHERE session_id = ?').run(input.sessionId);
    for (const entry of input.responses) {
      const item = itemByKey.get(entry.itemKey)!;
      const provider = answerProvider;
      const answerKey = item.answer_key_json === null ? null : safeParse(item.answer_key_json);
      const payload = safeParse(item.payload_json);
      const graded = provider
        ? provider.grade({
            itemKey: item.item_key,
            type: item.type as never,
            payload,
            answerKey,
            response: entry.response,
            maxScore: Number(item.max_score) || 0,
          })
        : { score: null, isCorrect: null, feedback: '未注册的题型，待人工批改' };
      if (graded.score === null || graded.score === undefined) hasManual = true;
      else totalScore += Number(graded.score) || 0;
      db.prepare(
        `INSERT INTO answer_responses
           (session_id, item_key, response_json, score, is_correct, grader, feedback, manual_override, revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
         ON CONFLICT(session_id, item_key) DO UPDATE SET
           response_json = excluded.response_json,
           score = excluded.score,
           is_correct = excluded.is_correct,
           grader = excluded.grader,
           feedback = excluded.feedback,
           updated_at = excluded.updated_at`,
      ).run(
        input.sessionId,
        entry.itemKey,
        JSON.stringify(entry.response ?? null),
        graded.score ?? null,
        graded.isCorrect === undefined || graded.isCorrect === null ? null : graded.isCorrect ? 1 : 0,
        provider ? `plugin:${activity.pluginId}` : 'system',
        graded.feedback ?? null,
        now,
      );
    }

    const maxScore = itemRows.reduce((sum, row) => sum + (Number(row.max_score) || 0), 0);
    db.prepare(
      'UPDATE answer_sessions SET score = ?, max_score = ?, needs_manual_review = ?, updated_at = ? WHERE id = ?',
    ).run(hasManual ? null : totalScore, maxScore, hasManual ? 1 : 0, now, input.sessionId);

    const submitted = submitAnswerSession(db, {
      sessionId: input.sessionId,
      actorId: input.actorId ?? input.studentId,
      now,
    });
    if (!submitted.ok) return submitted;
    return {
      ok: true,
      value: {
        sessionId: submitted.value.id,
        status: submitted.value.status,
        needsManualReview: submitted.value.needsManualReview,
      },
    };
  });

  return run();
}

function safeParse(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 供路由复用的开卷封装（插件活动只允许实名学生）。 */
export function startPluginAnswerSession(
  db: Database.Database,
  activityId: string,
  studentId: string,
): AnswerServiceResult<{ sessionId: string; created: boolean }> {
  const activity = getAnswerActivity(db, activityId);
  if (!activity || !activity.pluginId) return { ok: false, code: 'ANSWER_NOT_FOUND', status: 404 };
  const started = startAnswerSession(db, { activityId, studentId });
  if (!started.ok) return started;
  return { ok: true, value: { sessionId: started.value.session.id, created: started.value.created } };
}
