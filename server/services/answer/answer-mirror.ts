/**
 * 统一答题通道 · 影子双写（阶段 2）。
 *
 * 本模块只解决两件事：
 * 1. **准入**：按 `site_settings.answer_channel_json` 解析出的策略判断「这一次写入
 *    要不要镜像」——总开关 `mode=off`、来源 `write!=shadow`、采样未命中都直接跳过；
 * 2. **失败隔离**：镜像写在旧事务**之外**执行，任何异常都只记一条 warn 日志并吞掉，
 *    绝不影响旧接口的响应与状态码（阶段 2 的验收前提）。
 *
 * 镜像写入本身的幂等性由三处保证：
 * - 活动绑定 `UNIQUE(source_type, source_id)` + `ON CONFLICT DO NOTHING`；
 * - 会话按 `(activity_id, student_id, attempt_no=1)` 先查后写（旧通道每名学生只有
 *   一条事实，镜像也只保留一条，重复提交是覆盖而不是新增 attempt）；
 * - 响应先删后插（同一会话的 item_key 集合由本次写入决定），重放不会累积脏行。
 *
 * 阶段 3 之前需要重新评估：`answer_events.seq` 目前是「先 MAX+1 再 INSERT」的
 * 单写者假设，没有 UNIQUE(activity_id, seq) 约束。阶段 3 一旦引入并发写者
 * （插件 / 异步补偿），必须改为 UNIQUE 索引 + 冲突重试。
 */
import type Database from 'better-sqlite3';
import { v7 as uuidv7 } from 'uuid';
import {
  makeAnswerItemId,
  makeAnswerSessionId,
  type AnswerItemType,
  type AnswerSourceType,
} from '../../../packages/core/answer-contract/index.js';
import { resolveAnswerChannelPolicy, type AnswerChannelPolicy } from '../runtime-policies.js';

export type AnswerMirrorGateReason = 'enabled' | 'mode_off' | 'source_not_shadow' | 'sampled_out';

export interface AnswerMirrorGate {
  readonly enabled: boolean;
  readonly reason: AnswerMirrorGateReason;
}

/**
 * 纯函数准入判定（单测直接覆盖四种分支，不依赖数据库）。
 *
 * `random` 由调用方注入（默认 `Math.random`），采样只在 `write=shadow` 时生效：
 * 采样丢掉的写入意味着该行不会出现在新表里，对账脚本会把它们计入
 * `missing_in_unified`，因此生产上建议 `sampleRate=1`，采样只用于高峰降压。
 */
export function evaluateAnswerMirrorGate(
  policy: AnswerChannelPolicy,
  source: AnswerSourceType,
  random: number = Math.random(),
): AnswerMirrorGate {
  if (policy.mode === 'off') return { enabled: false, reason: 'mode_off' };
  const sourcePolicy = policy.sources[source];
  if (!sourcePolicy || sourcePolicy.write !== 'shadow') return { enabled: false, reason: 'source_not_shadow' };
  if (sourcePolicy.sampleRate <= 0 || random >= sourcePolicy.sampleRate)
    return { enabled: false, reason: 'sampled_out' };
  return { enabled: true, reason: 'enabled' };
}

export interface AnswerMirrorOptions {
  /** 已解析的策略；不传则每次按当前设置读取（旧通道写入频率低，一次 SELECT 可接受）。 */
  policy?: AnswerChannelPolicy;
  random?: number;
  /** 测试注入用；默认 `console.warn`。 */
  logger?: (message: string, error: unknown) => void;
}

/** 默认日志：单行、带来源与错误摘要，不打印作答内容。 */
function defaultMirrorLogger(source: AnswerSourceType, error: unknown): void {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.warn(`[answer-mirror] source=${source} mirror failed (legacy write kept): ${detail}`);
}

/**
 * 在旧写路径完成后调用：命中开关才执行 `writer`，异常只记日志。
 *
 * 返回 `true` 表示本次镜像成功落库，`false` 表示跳过或失败 ——
 * 调用方**不应**根据返回值改变旧接口响应。
 */
export function withAnswerMirror(
  db: Database.Database,
  source: AnswerSourceType,
  writer: () => void,
  options: AnswerMirrorOptions = {},
): boolean {
  try {
    const policy = options.policy ?? resolveAnswerChannelPolicy(db);
    const gate = evaluateAnswerMirrorGate(policy, source, options.random);
    if (!gate.enabled) return false;
    writer();
    return true;
  } catch (error) {
    (options.logger ?? ((message, err) => defaultMirrorLogger(source, err)))(`answer-mirror:${source}`, error);
    return false;
  }
}

// ── 镜像写入原语（由 adapters/* 组合调用） ──────────────────────────

export interface MirrorItemInput {
  itemKey: string;
  ordinal?: number;
  type: AnswerItemType;
  /** 学生可见载荷；**不得**包含正确答案。 */
  payload?: unknown;
  /** 仅服务端可读；不传表示该题没有可判定答案。 */
  answerKey?: unknown;
  maxScore?: number;
}

/** 幂等登记题目（`UNIQUE(activity_id, item_key)`）；已存在时不覆盖。 */
export function ensureMirrorItems(
  db: Database.Database,
  activityId: string,
  items: readonly MirrorItemInput[],
  now = Date.now(),
): void {
  const insert = db.prepare(
    `INSERT INTO answer_items
       (id, activity_id, item_key, ordinal, type, payload_json, answer_key_json, max_score, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(activity_id, item_key) DO NOTHING`,
  );
  for (const item of items) {
    insert.run(
      makeAnswerItemId(uuidv7()),
      activityId,
      item.itemKey,
      item.ordinal ?? 0,
      item.type,
      JSON.stringify(item.payload ?? {}),
      item.answerKey === undefined ? null : JSON.stringify(item.answerKey),
      item.maxScore ?? 0,
      now,
    );
  }
}

export interface MirrorSessionInput {
  activityId: string;
  studentId: string;
  submittedAt: number;
  score?: number | null;
  maxScore?: number | null;
  now?: number;
}

/**
 * 旧通道「一名学生一条事实」的镜像：按 `(activity, student, attempt 1)` 先查后写。
 *
 * 重复提交（改票 / 重交通票）走 UPDATE，只递增 `revision`，不新增 attempt ——
 * 旧表的 `UNIQUE(poll_id, student_id)` / `UNIQUE(session_id, student_id)` 就是覆盖语义。
 */
export function upsertMirrorSession(db: Database.Database, input: MirrorSessionInput): { id: string } {
  const now = input.now ?? Date.now();
  const existing = db
    .prepare(
      `SELECT id FROM answer_sessions
        WHERE activity_id = ? AND student_id = ? AND anon_key IS NULL AND attempt_no = 1`,
    )
    .get(input.activityId, input.studentId) as { id: string } | undefined;

  if (existing) {
    db.prepare(
      `UPDATE answer_sessions
          SET status = 'submitted', submitted_at = ?, score = ?, max_score = ?,
              revision = revision + 1, updated_at = ?
        WHERE id = ?`,
    ).run(input.submittedAt, input.score ?? null, input.maxScore ?? null, now, existing.id);
    return { id: existing.id };
  }

  const id = makeAnswerSessionId(uuidv7());
  db.prepare(
    `INSERT INTO answer_sessions
       (id, activity_id, student_id, anon_key, attempt_no, status, started_at, deadline_at,
        submitted_at, score, max_score, needs_manual_review, revision, created_at, updated_at)
     VALUES (?, ?, ?, NULL, 1, 'submitted', ?, NULL, ?, ?, ?, 0, 0, ?, ?)`,
  ).run(
    id,
    input.activityId,
    input.studentId,
    input.submittedAt,
    input.submittedAt,
    input.score ?? null,
    input.maxScore ?? null,
    now,
    now,
  );
  return { id };
}

export interface MirrorResponseInput {
  itemKey: string;
  response: unknown;
  score?: number | null;
  isCorrect?: boolean | null;
  feedback?: string | null;
  updatedAt?: number;
}

/**
 * 覆盖式写入会话的作答（先删后插）。
 *
 * 用「删」而不是逐条 upsert，是因为改票/改通票时旧选项对应的 response 必须消失，
 * 否则对账会在同一会话里看到多个选项、误判为差异。
 */
export function replaceMirrorResponses(
  db: Database.Database,
  sessionId: string,
  responses: readonly MirrorResponseInput[],
  now = Date.now(),
): void {
  db.prepare('DELETE FROM answer_responses WHERE session_id = ?').run(sessionId);
  const insert = db.prepare(
    `INSERT INTO answer_responses
       (session_id, item_key, response_json, score, is_correct, grader, feedback, manual_override, revision, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?)`,
  );
  for (const response of responses) {
    insert.run(
      sessionId,
      response.itemKey,
      JSON.stringify(response.response ?? null),
      response.score ?? null,
      response.isCorrect === null || response.isCorrect === undefined ? null : response.isCorrect ? 1 : 0,
      'auto',
      response.feedback ?? null,
      response.updatedAt ?? now,
    );
  }
}
