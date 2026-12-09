/**
 * 奖励履约（积分商城 M2，G2 / G3）。
 *
 * 兑换事务只负责「钱」：余额扣减、负流水、兑换记录、库存扣减在同一原子事务里
 * 完成（CreditRedemptionService）。「货」的交付是异步的，必须放在事务之外——
 * 履约器是插件 RPC，异步，塞不进 better-sqlite3 的同步事务。语义因此是：
 * 「钱先原子扣完，交付异步补」。
 *
 * 交付状态全部自持于 reward_fulfillments：
 * - pending   已创建、尚未交付成功（可重试）
 * - fulfilled 交付成功
 * - failed    不可重试失败或超过最大重试次数（转人工 / 退款兜底）
 * - refunded  已退款回收
 *
 * 重试不占用 pending_side_effects：后者面向「事件重投」，而履约重试需要按
 * kind 重新分发、按 attempts 退避，状态天然属于 reward_fulfillments
 * （迁移 097 已备 (status, updated_at) 重试索引）。
 */
import type { Database } from 'better-sqlite3';
import { v7 as uuidv7 } from 'uuid';
import type { CreditEventPublisher } from './credit-award-service.js';

/** 履约器返回值：成功（可带外部回执）/ 失败（区分可重试与不可重试）。 */
export type FulfillOutcome =
  { ok: true; ref?: string; payload?: unknown } | { ok: false; retryable: boolean; message: string };

/** 履约器输入（payload 来自商品自定义配置或插件自有表）。 */
export interface RewardFulfillPayload {
  redemptionId: string;
  rewardId: string;
  studentId: string;
  classId: string;
  payload: unknown;
}

/**
 * 履约器：内容插件注册，宿主按 kind 分发。
 *
 * owner 由宿主注入（照 SubmissionAdapter.descriptor.owner 的既有做法），
 * 插件不可自报；注销也按 owner 整批清理，卸载插件不会留下孤儿分发目标。
 */
export interface RewardFulfiller {
  /** 与 reward_catalog.fulfillment_kind 对应 */
  readonly kind: string;
  fulfill(input: RewardFulfillPayload): Promise<FulfillOutcome>;
  /** 退款时回滚交付（可选） */
  refund?(input: { redemptionId: string; rewardId: string; studentId: string }): Promise<void>;
}

export interface RegisteredFulfiller {
  kind: string;
  owner: string;
  fulfiller: RewardFulfiller;
}

export interface FulfillmentRegistration {
  dispose(): void;
}

export type FulfillmentStatus = 'pending' | 'fulfilled' | 'failed' | 'refunded';

export interface RewardFulfillmentRecord {
  id: string;
  redemptionId: string;
  rewardId: string;
  studentId: string;
  classId: string;
  sourcePluginId: string | null;
  kind: string;
  status: FulfillmentStatus;
  attempts: number;
  lastError: string | null;
  payload: unknown;
  fulfilledAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface StartFulfillmentInput {
  redemptionId: string;
  rewardId: string;
  studentId: string;
  classId: string;
  kind: string;
  sourcePluginId?: string | null;
  payload?: unknown;
}

export interface DispatchResult {
  ok: boolean;
  status: FulfillmentStatus;
  retryable?: boolean;
  message?: string;
  idempotentHit?: boolean;
}

/** 履约注册表：按 kind 分发，owner 隔离，停用时按 owner 整批注销。 */
export class RewardFulfillmentRegistry {
  private readonly byKind = new Map<string, RegisteredFulfiller>();

  /**
   * 注册履约器。owner 必须由宿主注入（插件包装层负责）。
   * - 同一 kind 已被其他 owner 占用 → 抛错，避免插件间抢分发目标；
   * - 同一 owner 重新注册同一 kind → 覆盖（插件重载场景）。
   */
  register(fulfiller: RewardFulfiller, owner?: string): FulfillmentRegistration {
    if (!fulfiller || typeof fulfiller.kind !== 'string' || !fulfiller.kind) {
      throw new Error('履约器必须提供非空 kind');
    }
    if (!owner) throw new Error('履约器 owner 必须由宿主注入（插件不可自报）');
    const existing = this.byKind.get(fulfiller.kind);
    if (existing && existing.owner !== owner) {
      throw new Error(`履约 kind "${fulfiller.kind}" 已被插件 "${existing.owner}" 占用`);
    }
    this.byKind.set(fulfiller.kind, { kind: fulfiller.kind, owner, fulfiller });
    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        const cur = this.byKind.get(fulfiller.kind);
        // 仅当当前登记仍是本实例时才删除，避免误删同 kind 的后来者。
        if (cur && cur.fulfiller === fulfiller) this.byKind.delete(fulfiller.kind);
      },
    };
  }

  get(kind: string): RegisteredFulfiller | undefined {
    return this.byKind.get(kind);
  }

  list(): Array<{ kind: string; owner: string }> {
    return Array.from(this.byKind.values()).map((r) => ({ kind: r.kind, owner: r.owner }));
  }

  /** 卸载插件时按 owner 整批注销其全部履约器。 */
  unregisterByOwner(owner: string): number {
    let removed = 0;
    for (const [kind, rec] of this.byKind) {
      if (rec.owner === owner) {
        this.byKind.delete(kind);
        removed += 1;
      }
    }
    return removed;
  }
}

interface FulfillmentRow {
  id: string;
  redemption_id: string;
  reward_id: string;
  student_id: string;
  class_id: string;
  source_plugin_id: string | null;
  kind: string;
  status: FulfillmentStatus;
  attempts: number;
  last_error: string | null;
  payload_json: string | null;
  fulfilled_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface RewardFulfillmentServiceOptions {
  registry: RewardFulfillmentRegistry;
  eventPublisher?: CreditEventPublisher;
  /** 最大重试次数（含首次）；超过后转 failed。默认 5。 */
  maxAttempts?: number;
}

export class RewardFulfillmentService {
  private readonly db: Database;
  private readonly registry: RewardFulfillmentRegistry;
  private readonly eventPublisher?: CreditEventPublisher;
  private readonly maxAttempts: number;

  constructor(db: Database, options: RewardFulfillmentServiceOptions) {
    this.db = db;
    this.registry = options.registry;
    this.eventPublisher = options.eventPublisher;
    this.maxAttempts = options.maxAttempts ?? 5;
  }

  /**
   * 为一次兑换创建（或复用）履约记录。同一 redemption_id 至多一条（唯一索引）。
   * 幂等：重复调用返回既有记录，不重复建行。
   */
  ensure(input: StartFulfillmentInput): RewardFulfillmentRecord {
    const now = Date.now();
    const existing = this.db
      .prepare('SELECT * FROM reward_fulfillments WHERE redemption_id = ?')
      .get(input.redemptionId) as FulfillmentRow | undefined;
    if (existing) return this.map(existing);
    this.db
      .prepare(
        `INSERT INTO reward_fulfillments (
           id, redemption_id, reward_id, student_id, class_id, source_plugin_id,
           kind, status, attempts, last_error, payload_json, fulfilled_at,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, NULL, ?, ?)`,
      )
      .run(
        `ful_${uuidv7()}`,
        input.redemptionId,
        input.rewardId,
        input.studentId,
        input.classId,
        input.sourcePluginId ?? null,
        input.kind,
        input.payload === undefined ? null : JSON.stringify(input.payload),
        now,
        now,
      );
    return this.getByRedemptionId(input.redemptionId)!;
  }

  /**
   * 启动履约：确保记录存在后异步分发（fire-and-forget）。
   * kind 为 'none'/空时无需履约，直接返回 null。
   */
  start(input: StartFulfillmentInput): RewardFulfillmentRecord | null {
    if (!input.kind || input.kind === 'none') return null;
    const rec = this.ensure(input);
    void this.dispatch(rec.id).catch(() => {
      /* dispatch 内部已记录 last_error 与重试，不会再抛到这里 */
    });
    return rec;
  }

  /** 同步分发一次（供测试与重试 worker 调用）。 */
  async dispatch(id: string): Promise<DispatchResult> {
    const row = this.getById(id);
    if (!row) return { ok: false, status: 'failed', message: '履约记录不存在' };
    if (row.status === 'fulfilled' || row.status === 'refunded' || row.status === 'failed') {
      return { ok: row.status === 'fulfilled', status: row.status, idempotentHit: true };
    }

    const registered = this.registry.get(row.kind);
    if (!registered) {
      return this.finalizeFailure(row, false, `未注册履约器：kind=${row.kind}`);
    }

    const attempts = row.attempts + 1;
    this.db
      .prepare('UPDATE reward_fulfillments SET attempts = ?, updated_at = ? WHERE id = ?')
      .run(attempts, Date.now(), row.id);

    try {
      const outcome = await registered.fulfiller.fulfill({
        redemptionId: row.redemptionId,
        rewardId: row.rewardId,
        studentId: row.studentId,
        classId: row.classId,
        payload: row.payload,
      });
      if (outcome.ok) {
        return this.finalizeSuccess(row, outcome.ref, outcome.payload);
      }
      if (outcome.retryable && attempts < this.maxAttempts) {
        return this.keepPending(row, outcome.message);
      }
      return this.finalizeFailure(row, outcome.retryable, outcome.message);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempts < this.maxAttempts) return this.keepPending(row, message);
      return this.finalizeFailure(row, true, message);
    }
  }

  /**
   * 重试到期的 pending 履约（backoff 按 attempts 指数退避）。
   * 由 server 周期调用；单测直接调。
   */
  async retryDue(now = Date.now(), limit = 20): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT * FROM reward_fulfillments
          WHERE status = 'pending' AND updated_at <= ?
          ORDER BY updated_at ASC LIMIT ?`,
      )
      .all(now, limit) as FulfillmentRow[];
    let dispatched = 0;
    for (const row of rows) {
      const backoff = Math.min(60_000, 1000 * 2 ** Math.min(row.attempts, 6));
      if (now - row.updated_at < backoff) continue;
      await this.dispatch(row.id);
      dispatched += 1;
    }
    return dispatched;
  }

  /** 退款回收：调用履约器 refund 并把状态置 refunded（best-effort，不阻塞退款主流程）。 */
  async refund(redemptionId: string): Promise<boolean> {
    const row = this.db.prepare('SELECT * FROM reward_fulfillments WHERE redemption_id = ?').get(redemptionId) as
      FulfillmentRow | undefined;
    if (!row) return false;
    if (row.status === 'refunded') return true;
    const registered = this.registry.get(row.kind);
    if (registered?.fulfiller.refund) {
      try {
        await registered.fulfiller.refund({
          redemptionId: row.redemption_id,
          rewardId: row.reward_id,
          studentId: row.student_id,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.db
          .prepare(`UPDATE reward_fulfillments SET last_error = ?, updated_at = ? WHERE id = ?`)
          .run(`refund failed: ${message}`, Date.now(), row.id);
      }
    }
    this.db
      .prepare(`UPDATE reward_fulfillments SET status = 'refunded', updated_at = ? WHERE id = ?`)
      .run(Date.now(), row.id);
    return true;
  }

  getById(id: string): RewardFulfillmentRecord | null {
    const row = this.db.prepare('SELECT * FROM reward_fulfillments WHERE id = ?').get(id) as FulfillmentRow | undefined;
    return row ? this.map(row) : null;
  }

  getByRedemptionId(redemptionId: string): RewardFulfillmentRecord | null {
    const row = this.db.prepare('SELECT * FROM reward_fulfillments WHERE redemption_id = ?').get(redemptionId) as
      FulfillmentRow | undefined;
    return row ? this.map(row) : null;
  }

  listByStudent(studentId: string, limit = 50): RewardFulfillmentRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM reward_fulfillments
          WHERE student_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(studentId, Math.max(1, Math.min(200, limit))) as FulfillmentRow[];
    return rows.map((r) => this.map(r));
  }

  private finalizeSuccess(
    row: RewardFulfillmentRecord,
    ref: string | undefined,
    extraPayload: unknown,
  ): DispatchResult {
    const now = Date.now();
    const payload =
      ref !== undefined || extraPayload !== undefined
        ? JSON.stringify({ ref: ref ?? null, result: extraPayload ?? null })
        : row.payload === null
          ? null
          : JSON.stringify(row.payload);
    this.db
      .prepare(
        `UPDATE reward_fulfillments
            SET status = 'fulfilled', fulfilled_at = ?, last_error = NULL, payload_json = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(now, payload, now, row.id);
    this.publish({
      id: `reward.fulfilled:${row.id}`,
      type: 'reward.fulfilled',
      source: 'reward-fulfillment',
      payload: {
        fulfillmentId: row.id,
        redemptionId: row.redemptionId,
        rewardId: row.rewardId,
        studentId: row.studentId,
        classId: row.classId,
        kind: row.kind,
        ref: ref ?? null,
      },
      timestamp: now,
    });
    return { ok: true, status: 'fulfilled' };
  }

  private keepPending(row: RewardFulfillmentRecord, message: string): DispatchResult {
    this.db
      .prepare(`UPDATE reward_fulfillments SET status = 'pending', last_error = ?, updated_at = ? WHERE id = ?`)
      .run(message, Date.now(), row.id);
    return { ok: false, status: 'pending', retryable: true, message };
  }

  private finalizeFailure(row: RewardFulfillmentRecord, retryable: boolean, message: string): DispatchResult {
    const now = Date.now();
    this.db
      .prepare(`UPDATE reward_fulfillments SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`)
      .run(message, now, row.id);
    this.publish({
      id: `reward.fulfillment_failed:${row.id}`,
      type: 'reward.fulfillment_failed',
      source: 'reward-fulfillment',
      payload: {
        fulfillmentId: row.id,
        redemptionId: row.redemptionId,
        rewardId: row.rewardId,
        studentId: row.studentId,
        classId: row.classId,
        kind: row.kind,
        retryable,
        message,
      },
      timestamp: now,
    });
    return { ok: false, status: 'failed', retryable, message };
  }

  private publish(event: { id: string; type: string; source: string; payload: unknown; timestamp: number }): void {
    if (!this.eventPublisher) return;
    void this.eventPublisher.publish(event).catch((err) => {
      console.warn(`[reward-fulfillment] ${event.type} 发布失败`, err);
    });
  }

  private map(r: FulfillmentRow): RewardFulfillmentRecord {
    let payload: unknown = null;
    if (typeof r.payload_json === 'string') {
      try {
        payload = JSON.parse(r.payload_json);
      } catch {
        payload = null;
      }
    }
    return {
      id: r.id,
      redemptionId: r.redemption_id,
      rewardId: r.reward_id,
      studentId: r.student_id,
      classId: r.class_id,
      sourcePluginId: r.source_plugin_id ?? null,
      kind: r.kind,
      status: r.status,
      attempts: r.attempts,
      lastError: r.last_error ?? null,
      payload,
      fulfilledAt: r.fulfilled_at ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }
}

/** 周期重试 worker。返回停止函数；测试不要调用。 */
export function startRewardFulfillmentWorker(service: RewardFulfillmentService, intervalMs = 5000): () => void {
  const timer = setInterval(() => {
    void service.retryDue().catch(() => {});
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
