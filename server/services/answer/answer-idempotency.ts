/**
 * 统一答题通道 · 请求级幂等账本（迁移 101 的 `answer_idempotency`）。
 *
 * 语义与 `courseware-idempotency.ts` 完全一致（计划 §5.3 / §9.2）：
 * - 同 `(session_id, client_request_id)` + 同请求 hash → 重放首次响应，不重复执行；
 * - 同 key + 不同 hash → `ANSWER_IDEMPOTENCY_CONFLICT`（409），不静默覆盖。
 *
 * 差异只在主键粒度：课件账本按 (attempt, message)，答题按 (session, client_request_id)，
 * 这样「同一学生同一会话的重复提交」天然落到同一行。
 *
 * 7 天 TTL：覆盖当堂重试、跨天补交与事后排查；清理由调用方调度（阶段 3 起接入）。
 */
import crypto from 'crypto';
import type Database from 'better-sqlite3';

export const ANSWER_IDEMPOTENCY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AnswerIdempotencyRow {
  session_id: string;
  client_request_id: string;
  request_hash: string;
  response_status: number;
  response_json: string;
  created_at: number;
}

export type AnswerIdempotencyBeginResult =
  | { kind: 'new' }
  | { kind: 'replay'; status: number; body: string; createdAt: number }
  | { kind: 'conflict'; createdAt: number };

/**
 * 稳定序列化：对象键排序后再 stringify，保证同一内容不同键序得到同一 hash。
 * （与课件账本同一算法，刻意复制而非耦合：两个域可以各自演进 hash 口径。）
 */
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = stableValue(source[key]);
    return sorted;
  }
  return value;
}

export function hashAnswerRequest(value: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(stableValue(value ?? null)))
    .digest('hex');
}

/** 判断该 (session, clientRequestId) 是首次请求、可重放，还是 ID 复用冲突。 */
export function beginAnswerRequest(
  db: Database.Database,
  sessionId: string,
  clientRequestId: string,
  requestHash: string,
): AnswerIdempotencyBeginResult {
  const row = db
    .prepare(
      `SELECT request_hash, response_status, response_json, created_at
         FROM answer_idempotency
        WHERE session_id = ? AND client_request_id = ?`,
    )
    .get(sessionId, clientRequestId) as AnswerIdempotencyRow | undefined;

  if (!row) return { kind: 'new' };
  if (row.request_hash !== requestHash) return { kind: 'conflict', createdAt: row.created_at };
  return { kind: 'replay', status: row.response_status, body: row.response_json, createdAt: row.created_at };
}

/**
 * 记录首次成功响应。并发重试时后到者不覆盖先到者（ON CONFLICT DO NOTHING），
 * 「先落库的那次结果」才是重放口径。
 */
export function completeAnswerRequest(
  db: Database.Database,
  sessionId: string,
  clientRequestId: string,
  requestHash: string,
  status: number,
  body: string,
): void {
  db.prepare(
    `INSERT INTO answer_idempotency
       (session_id, client_request_id, request_hash, response_status, response_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id, client_request_id) DO NOTHING`,
  ).run(sessionId, clientRequestId, requestHash, status, body, Date.now());
}

/** 清理超过 TTL 的幂等记录，返回删除行数。 */
export function cleanupAnswerIdempotency(
  db: Database.Database,
  options: { now?: number; ttlMs?: number } = {},
): number {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? ANSWER_IDEMPOTENCY_TTL_MS;
  const result = db.prepare('DELETE FROM answer_idempotency WHERE created_at < ?').run(now - ttlMs);
  return result.changes;
}
