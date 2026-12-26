/**
 * 统一答题通道领域服务（阶段 1 骨架）。
 *
 * 只做三件事：
 * 1. **行 ↔ DTO 适配**：把 `answer_*` 表的 snake_case 行翻译成契约包里的 DTO，
 *    并在这一层吃掉 `reveal_policy_json` / `config_json` 的解析失败；
 * 2. **绑定登记**：`ensureAnswerActivityBinding` 给旧通道对象幂等登记一条 activity
 *    （`UNIQUE(source_type, source_id)` + `ON CONFLICT DO NOTHING`）；
 * 3. **状态机与事务**：开卷（`startAnswerSession`）、交卷（`submitAnswerSession`）、
 *    追加事件（`appendAnswerEvent`），全部在 better-sqlite3 的同步事务里完成。
 *
 * 阶段 1 不接线：没有任何旧通道调用本模块，也没有写接口暴露给前端；
 * 旧通道的读写路径完全不变（见优化计划 §10 阶段 2/3）。
 */
import type Database from 'better-sqlite3';
import { v7 as uuidv7 } from 'uuid';
import {
  ANSWER_ERROR_CODES,
  ANSWER_ERROR_STATUS,
  ANSWER_SOURCE_ADAPTER,
  canTransitionSession,
  decideSubmit,
  isRejectedSubmit,
  makeAnswerActivityId,
  makeAnswerEventId,
  makeAnswerSessionId,
  parseAnswerRevealPolicy,
  type AnswerActivityDto,
  type AnswerActivityStatus,
  type AnswerAdapterId,
  type AnswerErrorCode,
  type AnswerEventDto,
  type AnswerGradingPolicy,
  type AnswerIdentityMode,
  type AnswerItemDto,
  type AnswerItemType,
  type AnswerMode,
  type AnswerResponseDto,
  type AnswerSessionDto,
  type AnswerSessionStatus,
  type AnswerSourceType,
  type AnswerSubmitPolicy,
} from '../../../packages/core/answer-contract/index.js';

// ── 结果类型 ────────────────────────────────────────────────────────

export type AnswerServiceFailure = { readonly ok: false; readonly code: AnswerErrorCode; readonly status: number };

export type AnswerServiceResult<T> = { readonly ok: true; readonly value: T } | AnswerServiceFailure;

function fail(code: AnswerErrorCode): AnswerServiceFailure {
  return { ok: false, code, status: ANSWER_ERROR_STATUS[code] };
}

/** 统一的「失败 → HTTP」映射，路由层直接用（避免每个 handler 各写一份 switch）。 */
export function answerErrorBody(code: AnswerErrorCode): { success: false; code: AnswerErrorCode; error: string } {
  return { success: false, code, error: code };
}

// ── 行类型 ──────────────────────────────────────────────────────────

export interface AnswerActivityRow {
  id: string;
  source_type: string;
  source_id: string;
  adapter: string;
  mode: string;
  lesson_id: string | null;
  class_id: string | null;
  classroom_session_id: string | null;
  run_id: string | null;
  title: string;
  status: string;
  identity_mode: string;
  grading_policy: string;
  submit_policy: string;
  reveal_policy_json: string | null;
  config_json: string | null;
  plugin_id: string | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface AnswerItemRow {
  id: string;
  activity_id: string;
  item_key: string;
  ordinal: number;
  type: string;
  payload_json: string | null;
  max_score: number | null;
}

export interface AnswerSessionRow {
  id: string;
  activity_id: string;
  student_id: string | null;
  anon_key: string | null;
  attempt_no: number;
  status: string;
  started_at: number;
  deadline_at: number | null;
  submitted_at: number | null;
  score: number | null;
  max_score: number | null;
  needs_manual_review: number;
  revision: number;
  created_at: number;
  updated_at: number;
}

export interface AnswerResponseRow {
  session_id: string;
  item_key: string;
  response_json: string | null;
  score: number | null;
  is_correct: number | null;
  feedback: string | null;
  revision: number;
  updated_at: number;
}

export interface AnswerEventRow {
  id: string;
  activity_id: string;
  session_id: string | null;
  seq: number;
  event_type: string;
  payload_json: string | null;
  actor_id: string | null;
  actor_kind: string;
  created_at: number;
}

// ── 解析工具 ────────────────────────────────────────────────────────

function parseJsonObject(raw: string | null | undefined): Readonly<Record<string, unknown>> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* 坏行不阻塞读取：按空对象处理 */
  }
  return {};
}

function parseJsonValue(raw: string | null | undefined): unknown {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ── 行 → DTO（适配层） ──────────────────────────────────────────────

/**
 * `answer_activities` 行 → DTO。
 *
 * 数据库里带有 CHECK 约束，这里按声明值直接映射；`reveal_policy_json` 是唯一的
 * 自由文本列，解析失败退回默认策略而不是抛错（历史坏行不应让整页读不出来）。
 */
export function mapAnswerActivityRow(row: AnswerActivityRow): AnswerActivityDto {
  return {
    id: row.id,
    sourceType: row.source_type as AnswerSourceType,
    sourceId: row.source_id,
    adapter: row.adapter as AnswerAdapterId,
    mode: row.mode as AnswerMode,
    lessonId: row.lesson_id,
    classId: row.class_id,
    classroomSessionId: row.classroom_session_id,
    runId: row.run_id,
    title: row.title,
    status: row.status as AnswerActivityStatus,
    identityMode: row.identity_mode as AnswerIdentityMode,
    gradingPolicy: row.grading_policy as AnswerGradingPolicy,
    submitPolicy: row.submit_policy as AnswerSubmitPolicy,
    reveal: parseAnswerRevealPolicy(row.reveal_policy_json),
    config: parseJsonObject(row.config_json),
    pluginId: row.plugin_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** `answer_items` 行 → DTO。`answer_key_json` 刻意不参与映射。 */
export function mapAnswerItemRow(row: AnswerItemRow): AnswerItemDto {
  return {
    id: row.id,
    activityId: row.activity_id,
    itemKey: row.item_key,
    ordinal: row.ordinal,
    type: row.type as AnswerItemType,
    payload: parseJsonValue(row.payload_json),
    maxScore: row.max_score ?? 0,
  };
}

/** `answer_sessions` 行 → DTO。`anon_key` 刻意不参与映射（永不下发）。 */
export function mapAnswerSessionRow(row: AnswerSessionRow): AnswerSessionDto {
  return {
    id: row.id,
    activityId: row.activity_id,
    studentId: row.student_id,
    attemptNo: row.attempt_no,
    status: row.status as AnswerSessionStatus,
    startedAt: row.started_at,
    deadlineAt: row.deadline_at,
    submittedAt: row.submitted_at,
    score: row.score,
    maxScore: row.max_score,
    needsManualReview: row.needs_manual_review === 1,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapAnswerResponseRow(row: AnswerResponseRow): AnswerResponseDto {
  return {
    sessionId: row.session_id,
    itemKey: row.item_key,
    response: parseJsonValue(row.response_json),
    score: row.score,
    isCorrect: row.is_correct === null ? null : row.is_correct === 1,
    feedback: row.feedback,
    revision: row.revision,
    updatedAt: row.updated_at,
  };
}

export function mapAnswerEventRow(row: AnswerEventRow): AnswerEventDto {
  return {
    id: row.id,
    activityId: row.activity_id,
    sessionId: row.session_id,
    seq: row.seq,
    type: row.event_type,
    payload: parseJsonObject(row.payload_json),
    actorId: row.actor_id,
    actorKind: row.actor_kind as AnswerEventDto['actorKind'],
    createdAt: row.created_at,
  };
}

// ── 读取 ────────────────────────────────────────────────────────────

export function getAnswerActivity(db: Database.Database, activityId: string): AnswerActivityDto | null {
  const row = db.prepare('SELECT * FROM answer_activities WHERE id = ?').get(activityId) as
    AnswerActivityRow | undefined;
  return row ? mapAnswerActivityRow(row) : null;
}

export function getAnswerActivityBySource(
  db: Database.Database,
  sourceType: AnswerSourceType,
  sourceId: string,
): AnswerActivityDto | null {
  const row = db
    .prepare('SELECT * FROM answer_activities WHERE source_type = ? AND source_id = ?')
    .get(sourceType, sourceId) as AnswerActivityRow | undefined;
  return row ? mapAnswerActivityRow(row) : null;
}

export function listAnswerItems(db: Database.Database, activityId: string): AnswerItemDto[] {
  const rows = db
    .prepare('SELECT * FROM answer_items WHERE activity_id = ? ORDER BY ordinal ASC, item_key ASC')
    .all(activityId) as AnswerItemRow[];
  return rows.map(mapAnswerItemRow);
}

export function getAnswerSession(db: Database.Database, sessionId: string): AnswerSessionDto | null {
  const row = db.prepare('SELECT * FROM answer_sessions WHERE id = ?').get(sessionId) as AnswerSessionRow | undefined;
  return row ? mapAnswerSessionRow(row) : null;
}

export function listAnswerResponses(db: Database.Database, sessionId: string): AnswerResponseDto[] {
  const rows = db
    .prepare('SELECT * FROM answer_responses WHERE session_id = ? ORDER BY item_key ASC')
    .all(sessionId) as AnswerResponseRow[];
  return rows.map(mapAnswerResponseRow);
}

export function listAnswerEvents(
  db: Database.Database,
  activityId: string,
  options: { afterSeq?: number; sessionId?: string; limit?: number } = {},
): AnswerEventDto[] {
  const where = ['activity_id = ?'];
  const args: unknown[] = [activityId];
  if (typeof options.afterSeq === 'number') {
    where.push('seq > ?');
    args.push(options.afterSeq);
  }
  if (options.sessionId) {
    where.push('session_id = ?');
    args.push(options.sessionId);
  }
  const rows = db
    .prepare(`SELECT * FROM answer_events WHERE ${where.join(' AND ')} ORDER BY seq ASC LIMIT ?`)
    .all(...args, options.limit ?? 500) as AnswerEventRow[];
  return rows.map(mapAnswerEventRow);
}

// ── 绑定登记（旧通道 → 统一活动） ──────────────────────────────────

export interface EnsureAnswerActivityBindingInput {
  sourceType: AnswerSourceType;
  sourceId: string;
  title: string;
  mode?: AnswerMode;
  adapter?: AnswerAdapterId;
  lessonId?: string | null;
  classId?: string | null;
  classroomSessionId?: string | null;
  runId?: string | null;
  status?: AnswerActivityStatus;
  identityMode?: AnswerIdentityMode;
  gradingPolicy?: AnswerGradingPolicy;
  submitPolicy?: AnswerSubmitPolicy;
  revealPolicy?: Record<string, unknown>;
  config?: Record<string, unknown>;
  pluginId?: string | null;
  createdBy?: string | null;
  now?: number;
}

/**
 * 幂等登记一条 activity 绑定。
 *
 * 语义：`(source_type, source_id)` 已存在时**不覆盖**任何字段（旧通道是事实源，
 * 适配器每次写后都调一次，不能把教师改过的状态冲掉），只返回既有 DTO。
 * 并发登记由唯一约束 + `ON CONFLICT DO NOTHING` 兜底。
 */
export function ensureAnswerActivityBinding(
  db: Database.Database,
  input: EnsureAnswerActivityBindingInput,
): AnswerServiceResult<AnswerActivityDto> {
  const sourceId = String(input.sourceId ?? '').trim();
  if (!sourceId) return fail(ANSWER_ERROR_CODES.INVALID_RESPONSE);
  const title = String(input.title ?? '').trim();
  if (!title) return fail(ANSWER_ERROR_CODES.INVALID_RESPONSE);

  const now = input.now ?? Date.now();
  const insert = db.prepare(
    `INSERT INTO answer_activities
       (id, source_type, source_id, adapter, mode, lesson_id, class_id, classroom_session_id, run_id,
        title, status, identity_mode, grading_policy, submit_policy, reveal_policy_json, config_json,
        plugin_id, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_type, source_id) DO NOTHING`,
  );

  const run = db.transaction(() => {
    insert.run(
      makeAnswerActivityId(uuidv7()),
      input.sourceType,
      sourceId,
      input.adapter ?? ANSWER_SOURCE_ADAPTER[input.sourceType],
      input.mode ?? 'authoritative',
      input.lessonId ?? null,
      input.classId ?? null,
      input.classroomSessionId ?? null,
      input.runId ?? null,
      title,
      input.status ?? 'open',
      input.identityMode ?? 'named',
      input.gradingPolicy ?? 'none',
      input.submitPolicy ?? 'replace',
      JSON.stringify(input.revealPolicy ?? {}),
      JSON.stringify(input.config ?? {}),
      input.pluginId ?? null,
      input.createdBy ?? null,
      now,
      now,
    );
  });
  run();

  const activity = getAnswerActivityBySource(db, input.sourceType, sourceId);
  if (!activity) return fail(ANSWER_ERROR_CODES.NOT_FOUND);
  return { ok: true, value: activity };
}

// ── 会话生命周期 ────────────────────────────────────────────────────

export interface StartAnswerSessionInput {
  activityId: string;
  /** 实名身份（`named`）。与 `anonKey` 二选一。 */
  studentId?: string | null;
  /** 匿名身份键（`anonymous`）。调用方负责用服务端密钥做 HMAC，本层只存不解释。 */
  anonKey?: string | null;
  now?: number;
}

/**
 * 开卷：返回该身份在当前活动下的进行中会话。
 *
 * - 已有 `in_progress` 会话 → 直接续答（`created: false`）；
 * - 否则新开一次 attempt（`attempt_no = max + 1`），`created: true`；
 * - 身份二选一，同时给或不给都拒绝（避免同一学生产生实名/匿名两条事实）。
 */
export function startAnswerSession(
  db: Database.Database,
  input: StartAnswerSessionInput,
): AnswerServiceResult<{ session: AnswerSessionDto; created: boolean }> {
  const activity = getAnswerActivity(db, input.activityId);
  if (!activity) return fail(ANSWER_ERROR_CODES.NOT_FOUND);
  if (activity.status !== 'open') return fail(ANSWER_ERROR_CODES.SESSION_CLOSED);

  const studentId = input.studentId ? String(input.studentId) : null;
  const anonKey = input.anonKey ? String(input.anonKey) : null;
  if ((studentId === null) === (anonKey === null)) return fail(ANSWER_ERROR_CODES.INVALID_RESPONSE);

  const now = input.now ?? Date.now();

  const run = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT * FROM answer_sessions
          WHERE activity_id = ?
            AND COALESCE(student_id,'') = COALESCE(?, '')
            AND COALESCE(anon_key,'') = COALESCE(?, '')
            AND status = 'in_progress'
          ORDER BY attempt_no DESC
          LIMIT 1`,
      )
      .get(activity.id, studentId, anonKey) as AnswerSessionRow | undefined;
    if (existing) return { session: mapAnswerSessionRow(existing), created: false };

    const attemptRow = db
      .prepare(
        `SELECT COALESCE(MAX(attempt_no), 0) AS attempt_no FROM answer_sessions
          WHERE activity_id = ?
            AND COALESCE(student_id,'') = COALESCE(?, '')
            AND COALESCE(anon_key,'') = COALESCE(?, '')`,
      )
      .get(activity.id, studentId, anonKey) as { attempt_no: number };

    const sessionId = makeAnswerSessionId(uuidv7());
    db.prepare(
      `INSERT INTO answer_sessions
         (id, activity_id, student_id, anon_key, attempt_no, status, started_at, deadline_at,
          submitted_at, score, max_score, needs_manual_review, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'in_progress', ?, NULL, NULL, NULL, NULL, 0, 0, ?, ?)`,
    ).run(sessionId, activity.id, studentId, anonKey, (attemptRow?.attempt_no ?? 0) + 1, now, now, now);

    const row = db.prepare('SELECT * FROM answer_sessions WHERE id = ?').get(sessionId) as AnswerSessionRow;
    return { session: mapAnswerSessionRow(row), created: true };
  });

  return { ok: true, value: run() };
}

export interface SubmitAnswerSessionInput {
  sessionId: string;
  actorId?: string | null;
  now?: number;
}

/**
 * 交卷：按活动的 `submit_policy` 判定 + 状态机流转，并追加一条 `submit` 事件。
 *
 * 并发语义：`single_winner` 的「唯一赢家」由**单条条件 UPDATE** 保证（`NOT EXISTS`
 * 子查询与写入同语句），不做「先查后写」；SQLite 单写者进一步串行化。
 */
export function submitAnswerSession(
  db: Database.Database,
  input: SubmitAnswerSessionInput,
): AnswerServiceResult<AnswerSessionDto> {
  const now = input.now ?? Date.now();

  const run = db.transaction((): AnswerServiceResult<AnswerSessionDto> => {
    const sessionRow = db.prepare('SELECT * FROM answer_sessions WHERE id = ?').get(input.sessionId) as
      AnswerSessionRow | undefined;
    if (!sessionRow) return fail(ANSWER_ERROR_CODES.NOT_FOUND);
    const activityRow = db.prepare('SELECT * FROM answer_activities WHERE id = ?').get(sessionRow.activity_id) as
      AnswerActivityRow | undefined;
    if (!activityRow) return fail(ANSWER_ERROR_CODES.NOT_FOUND);

    const activity = mapAnswerActivityRow(activityRow);
    const session = mapAnswerSessionRow(sessionRow);
    const hasWinner = !!db
      .prepare(
        `SELECT 1 AS ok FROM answer_sessions
          WHERE activity_id = ? AND id <> ? AND status IN ('submitted','graded','released')
          LIMIT 1`,
      )
      .get(activity.id, session.id);

    const decision = decideSubmit({
      submitPolicy: activity.submitPolicy,
      activityStatus: activity.status,
      sessionStatus: session.status,
      hasWinner,
    });
    if (isRejectedSubmit(decision)) return fail(ANSWER_ERROR_CODES.SESSION_CLOSED);
    // replace 可覆盖「已提交」的会话（语义是改答案，不是重新开一次）；
    // 一旦 graded / released 即定稿，状态机不再允许回到 submitted。
    const isResubmit = session.status === 'submitted' && decision === 'replace';
    if (!isResubmit && !canTransitionSession(session.status, 'submitted')) {
      return fail(ANSWER_ERROR_CODES.SESSION_CLOSED);
    }

    // 已提交的 replace 不改状态，只刷新提交时间与 revision；
    // single_winner 的「唯一赢家」由下面的条件 UPDATE 原子保证，不做先查后写。
    const setStatus = session.status === 'in_progress' ? "status = 'submitted'," : '';
    const winnerGuard =
      activity.submitPolicy === 'single_winner'
        ? `AND NOT EXISTS (SELECT 1 FROM answer_sessions winner
                            WHERE winner.activity_id = ?
                              AND winner.id <> ?
                              AND winner.status IN ('submitted','graded','released'))`
        : '';
    const updated = db
      .prepare(
        `UPDATE answer_sessions
            SET ${setStatus} submitted_at = ?, revision = revision + 1, updated_at = ?
          WHERE id = ?
            AND status = ?
            ${winnerGuard}`,
      )
      .run(
        now,
        now,
        session.id,
        session.status,
        ...(activity.submitPolicy === 'single_winner' ? [activity.id, session.id] : []),
      );
    if (updated.changes !== 1) return fail(ANSWER_ERROR_CODES.SESSION_CLOSED);

    appendAnswerEvent(db, {
      activityId: activity.id,
      sessionId: session.id,
      type: 'submit',
      payload: { status: 'submitted', revision: session.revision + 1 },
      actorId: input.actorId ?? session.studentId,
      actorKind: 'user',
      now,
    });

    const row = db.prepare('SELECT * FROM answer_sessions WHERE id = ?').get(session.id) as AnswerSessionRow;
    return { ok: true, value: mapAnswerSessionRow(row) };
  });

  return run();
}

// ── 事件 ────────────────────────────────────────────────────────────

export interface AppendAnswerEventInput {
  activityId: string;
  sessionId?: string | null;
  type: string;
  payload?: Record<string, unknown>;
  actorId?: string | null;
  actorKind?: AnswerEventDto['actorKind'];
  now?: number;
}

/** 序号冲突的最大重试次数：并发写者数量远小于此，超过说明数据层异常。 */
export const MAX_ANSWER_EVENT_SEQ_RETRIES = 5;

export function isAnswerEventSeqConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  const message = (error as { message?: unknown }).message;
  return (
    (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') &&
    typeof message === 'string' &&
    message.includes('answer_events') &&
    message.includes('seq')
  );
}

/**
 * 事件序号冲突重试器（独立导出便于单测注入冲突）。
 *
 * `attempt` 抛出的错误若不是「同活动 seq 冲突」会原样上抛；是冲突则重新取号重试。
 * 抽成纯函数的原因：better-sqlite3 是同步 API，单测无法制造真正的交错写入，
 * 但可以注入一个「第一次冲突、第二次成功」的 attempt 来锁定重试语义。
 */
export function runAnswerEventSeqRetry<T>(
  nextSeq: () => number,
  attempt: (seq: number) => T,
  maxRetries: number = MAX_ANSWER_EVENT_SEQ_RETRIES,
): T {
  let lastConflict: unknown;
  for (let index = 0; index < maxRetries; index += 1) {
    try {
      return attempt(nextSeq());
    } catch (error) {
      if (!isAnswerEventSeqConflict(error)) throw error;
      lastConflict = error;
    }
  }
  throw lastConflict instanceof Error ? lastConflict : new Error('answer event seq conflict');
}

/**
 * 追加一条 append-only 事件。
 *
 * `seq` 按 activity 递增（断线补齐靠 `afterSeq`）；载荷由调用方保证**只带定位**，
 * 不带作答内容与答案键（口径见 `event-routing.ts` 的脱敏约定）。
 *
 * 并发语义：`answer_events(activity_id, seq)` 是唯一索引（迁移 103）。两个写者
 * 同时读到同一个 `MAX(seq)+1` 时，后插入者会收到 UNIQUE 冲突；这里捕获该冲突
 * 并重新取号重试，最多 {@link MAX_ANSWER_EVENT_SEQ_RETRIES} 次。SQLite 的约束
 * 失败只回滚失败的那条语句，不会破坏外层事务，因此在事务内调用也是安全的。
 */
export function appendAnswerEvent(db: Database.Database, input: AppendAnswerEventInput): AnswerEventDto {
  const now = input.now ?? Date.now();
  const nextSeq = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM answer_events WHERE activity_id = ?');
  const insert = db.prepare(
    `INSERT INTO answer_events
       (id, activity_id, session_id, seq, event_type, payload_json, actor_id, actor_kind, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectById = db.prepare('SELECT * FROM answer_events WHERE id = ?');

  return runAnswerEventSeqRetry(
    () => (nextSeq.get(input.activityId) as { seq: number }).seq,
    (seq) => {
      const id = makeAnswerEventId(uuidv7());
      insert.run(
        id,
        input.activityId,
        input.sessionId ?? null,
        seq,
        input.type,
        JSON.stringify(input.payload ?? {}),
        input.actorId ?? null,
        input.actorKind ?? 'user',
        now,
      );
      return mapAnswerEventRow(selectById.get(id) as AnswerEventRow);
    },
  );
}
