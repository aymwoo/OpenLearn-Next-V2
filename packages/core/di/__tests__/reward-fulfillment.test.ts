import { describe, it, expect, beforeEach, vi } from 'vitest';
import betterSqlite3 from 'better-sqlite3';
import {
  RewardFulfillmentRegistry,
  RewardFulfillmentService,
  type RewardFulfiller,
  type FulfillOutcome,
} from '../reward-fulfillment.js';
import type { CreditEventPublisher } from '../credit-award-service.js';

const BASE_INPUT = {
  redemptionId: 'red-1',
  rewardId: 'reward-pet-food',
  studentId: 'stu-1',
  classId: 'cls-1',
  kind: 'pet-food',
  sourcePluginId: 'ext-pet',
  payload: { amount: 1 },
};

describe('RewardFulfillmentService — 履约状态机（G2 / G3）', () => {
  let db: betterSqlite3.Database;
  let registry: RewardFulfillmentRegistry;
  let published: Array<{ type: string; payload: Record<string, unknown> }>;
  let publisher: CreditEventPublisher;
  let service: RewardFulfillmentService;

  /** 可编排行为的履约器桩 */
  class StubFulfiller implements RewardFulfiller {
    readonly kind: string;
    outcomes: FulfillOutcome[] = [];
    fulfills: unknown[] = [];
    refunds: string[] = [];
    refundImpl?: () => Promise<void>;
    constructor(kind: string) {
      this.kind = kind;
    }
    async fulfill(input: unknown): Promise<FulfillOutcome> {
      this.fulfills.push(input);
      return this.outcomes.shift() ?? { ok: true, ref: 'default' };
    }
    async refund(input: { redemptionId: string }): Promise<void> {
      this.refunds.push(input.redemptionId);
      if (this.refundImpl) await this.refundImpl();
    }
  }

  const makeService = (maxAttempts = 5) =>
    new RewardFulfillmentService(db, { registry, eventPublisher: publisher, maxAttempts });

  beforeEach(() => {
    db = betterSqlite3(':memory:');
    db.exec(`
      CREATE TABLE reward_fulfillments (
        id TEXT PRIMARY KEY,
        redemption_id TEXT NOT NULL,
        reward_id TEXT NOT NULL,
        student_id TEXT NOT NULL,
        class_id TEXT NOT NULL,
        source_plugin_id TEXT,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        payload_json TEXT,
        fulfilled_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX uq_reward_fulfillment_redemption ON reward_fulfillments(redemption_id);
    `);
    registry = new RewardFulfillmentRegistry();
    published = [];
    publisher = {
      publish: vi.fn(async (e) => {
        published.push({ type: e.type, payload: e.payload as Record<string, unknown> });
      }),
    };
    service = makeService();
  });

  it('履约成功：状态 fulfilled，发布 reward.fulfilled，带外部回执', async () => {
    const stub = new StubFulfiller('pet-food');
    stub.outcomes.push({ ok: true, ref: 'ext-order-9' });
    registry.register(stub, 'ext-pet');

    const rec = service.ensure(BASE_INPUT);
    expect(rec.status).toBe('pending');
    const result = await service.dispatch(rec.id);

    expect(result.ok).toBe(true);
    expect(result.status).toBe('fulfilled');
    const stored = service.getById(rec.id);
    expect(stored?.status).toBe('fulfilled');
    expect(stored?.fulfilledAt).toBeTruthy();
    expect(stored?.attempts).toBe(1);
    expect(published.find((e) => e.type === 'reward.fulfilled')?.payload.fulfillmentId).toBe(rec.id);
    expect(published.find((e) => e.type === 'reward.fulfilled')?.payload.ref).toBe('ext-order-9');
  });

  it('可重试失败：状态保持 pending，记录 last_error，不发 fulfilled 事件；重试后成功', async () => {
    const stub = new StubFulfiller('pet-food');
    stub.outcomes.push({ ok: false, retryable: true, message: 'busy' }, { ok: true, ref: 'ok' });
    registry.register(stub, 'ext-pet');

    const rec = service.ensure(BASE_INPUT);
    const first = await service.dispatch(rec.id);
    expect(first.ok).toBe(false);
    expect(first.status).toBe('pending');
    expect(first.retryable).toBe(true);
    let stored = service.getById(rec.id);
    expect(stored?.status).toBe('pending');
    expect(stored?.lastError).toBe('busy');
    expect(stored?.attempts).toBe(1);
    expect(published.some((e) => e.type === 'reward.fulfilled')).toBe(false);

    // 直接再分发（绕开退避）
    const second = await service.dispatch(rec.id);
    expect(second.ok).toBe(true);
    stored = service.getById(rec.id);
    expect(stored?.status).toBe('fulfilled');
    expect(stored?.attempts).toBe(2);
  });

  it('不可重试失败：状态 failed，发布 reward.fulfillment_failed', async () => {
    const stub = new StubFulfiller('pet-food');
    stub.outcomes.push({ ok: false, retryable: false, message: 'invalid sku' });
    registry.register(stub, 'ext-pet');

    const rec = service.ensure(BASE_INPUT);
    const result = await service.dispatch(rec.id);
    expect(result.status).toBe('failed');
    const stored = service.getById(rec.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.lastError).toBe('invalid sku');
    const failed = published.find((e) => e.type === 'reward.fulfillment_failed');
    expect(failed?.payload.retryable).toBe(false);
  });

  it('可重试失败但超过最大次数：转 failed', async () => {
    service = makeService(1);
    const stub = new StubFulfiller('pet-food');
    stub.outcomes.push({ ok: false, retryable: true, message: 'still busy' });
    registry.register(stub, 'ext-pet');

    const rec = service.ensure(BASE_INPUT);
    const result = await service.dispatch(rec.id);
    expect(result.status).toBe('failed');
    expect(service.getById(rec.id)?.status).toBe('failed');
  });

  it('未注册履约器：立即 failed（不可重试）', async () => {
    const rec = service.ensure({ ...BASE_INPUT, kind: 'ghost-kind' });
    const result = await service.dispatch(rec.id);
    expect(result.status).toBe('failed');
    expect(service.getById(rec.id)?.lastError).toContain('未注册履约器');
  });

  it('幂等：同一 redemption_id 只建一条；已 fulfilled 再 dispatch 直接返回', async () => {
    const stub = new StubFulfiller('pet-food');
    registry.register(stub, 'ext-pet');
    const rec1 = service.ensure(BASE_INPUT);
    const rec2 = service.ensure(BASE_INPUT);
    expect(rec2.id).toBe(rec1.id);
    expect(
      (
        db.prepare('SELECT COUNT(*) AS n FROM reward_fulfillments WHERE redemption_id = ?').get('red-1') as {
          n: number;
        }
      ).n,
    ).toBe(1);

    await service.dispatch(rec1.id);
    const again = await service.dispatch(rec1.id);
    expect(again.idempotentHit).toBe(true);
    expect(stub.fulfills).toHaveLength(1);
  });

  it('kind 为 none 时不创建履约记录（start 返回 null）', () => {
    const rec = service.start({ ...BASE_INPUT, kind: 'none' });
    expect(rec).toBeNull();
    expect((db.prepare('SELECT COUNT(*) AS n FROM reward_fulfillments').get() as { n: number }).n).toBe(0);
  });

  it('退款：调用履约器 refund 并置 refunded', async () => {
    const stub = new StubFulfiller('pet-food');
    registry.register(stub, 'ext-pet');
    const rec = service.ensure(BASE_INPUT);
    await service.dispatch(rec.id);
    expect(service.getById(rec.id)?.status).toBe('fulfilled');

    const ok = await service.refund('red-1');
    expect(ok).toBe(true);
    expect(stub.refunds).toEqual(['red-1']);
    expect(service.getById(rec.id)?.status).toBe('refunded');
    // 重复退款幂等
    await service.refund('red-1');
    expect(stub.refunds).toEqual(['red-1']);
  });

  it('注册表：同 kind 被他方占用拒绝；按 owner 整批注销', () => {
    const a = new StubFulfiller('shared');
    const b = new StubFulfiller('shared');
    registry.register(a, 'ext-a');
    expect(() => registry.register(b, 'ext-b')).toThrow(/已被插件/);
    expect(registry.list()).toEqual([{ kind: 'shared', owner: 'ext-a' }]);
    expect(registry.unregisterByOwner('ext-a')).toBe(1);
    expect(registry.get('shared')).toBeUndefined();
    // 注销后他方可以注册
    expect(() => registry.register(b, 'ext-b')).not.toThrow();
  });
});
