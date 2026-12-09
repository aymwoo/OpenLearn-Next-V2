import { describe, it, expect, beforeEach } from 'vitest';
import betterSqlite3 from 'better-sqlite3';
import { PointsLedgerService } from '../points-ledger-service.js';
import { CreditAwardService } from '../credit-award-service.js';
import { RewardCatalogService } from '../reward-catalog-service.js';
import { CreditRedemptionService, DEFAULT_REDEEM_DIMENSION } from '../credit-redemption-service.js';

describe('CreditRedemptionService — 学分兑换扣减事务', () => {
  let db: betterSqlite3.Database;
  let ledger: PointsLedgerService;
  let service: CreditRedemptionService;

  beforeEach(() => {
    db = betterSqlite3(':memory:');
    db.exec(`
      CREATE TABLE IF NOT EXISTS student_point_logs (
        id TEXT PRIMARY KEY,
        student_id TEXT NOT NULL,
        class_id TEXT NOT NULL,
        dimension_id TEXT NOT NULL,
        plugin_id TEXT,
        delta_points REAL NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reward_redemptions (
        id TEXT PRIMARY KEY,
        student_id TEXT NOT NULL,
        class_id TEXT NOT NULL,
        reward_id TEXT NOT NULL,
        reward_name TEXT,
        cost_points REAL NOT NULL,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'completed',
        point_log_id TEXT,
        balance_before REAL NOT NULL,
        balance_after REAL NOT NULL,
        actor_id TEXT,
        reason TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_reward_redemption_idem
        ON reward_redemptions(student_id, idempotency_key);
    `);
    ledger = new PointsLedgerService(db);
    service = new CreditRedemptionService(db, ledger);
  });

  const grant = (studentId: string, classId: string, amount: number, dim = DEFAULT_REDEEM_DIMENSION) =>
    ledger.addPointsSync(studentId, classId, dim, amount, 'earn:test');

  it('成功扣减：写负流水 + 兑换记录，余额正确', () => {
    grant('stu-1', 'cls-1', 100);
    const r = service.redeem({
      studentId: 'stu-1',
      classId: 'cls-1',
      rewardId: 'free-activity-1',
      costPoints: 30,
      idempotencyKey: 'fa1:session-1',
      actorId: 'user:stu-1:student',
    });

    expect(r.ok).toBe(true);
    expect(r.balanceBefore).toBe(100);
    expect(r.balanceAfter).toBe(70);
    expect(r.pointLogId).toBeTruthy();
    expect(service.getBalance('stu-1', 'cls-1')).toBe(70);

    const log = db
      .prepare('SELECT delta_points, reason, plugin_id FROM student_point_logs WHERE id = ?')
      .get(r.pointLogId) as { delta_points: number; reason: string; plugin_id: string };
    expect(log.delta_points).toBe(-30);
    expect(log.reason).toBe('redeem:free-activity-1');

    const redemption = db.prepare('SELECT * FROM reward_redemptions WHERE id = ?').get(r.redemptionId) as {
      balance_before: number;
      balance_after: number;
      status: string;
    };
    expect(redemption.balance_before).toBe(100);
    expect(redemption.balance_after).toBe(70);
    expect(redemption.status).toBe('completed');
  });

  it('余额不足：拒绝兑换且不写任何流水/记录', () => {
    grant('stu-2', 'cls-1', 10);
    const r = service.redeem({
      studentId: 'stu-2',
      classId: 'cls-1',
      rewardId: 'free-activity-2',
      costPoints: 50,
      idempotencyKey: 'fa2:session-1',
    });

    expect(r.ok).toBe(false);
    expect(r.code).toBe('INSUFFICIENT_CREDITS');
    expect(r.balanceBefore).toBe(10);
    expect(service.getBalance('stu-2', 'cls-1')).toBe(10);
    const count = (db.prepare('SELECT COUNT(*) AS n FROM reward_redemptions').get() as { n: number }).n;
    expect(count).toBe(0);
  });

  it('幂等：同一 idempotencyKey 重复兑换只扣一次', () => {
    grant('stu-3', 'cls-1', 100);
    const input = {
      studentId: 'stu-3',
      classId: 'cls-1',
      rewardId: 'free-activity-3',
      costPoints: 20,
      idempotencyKey: 'fa3:session-1',
    };
    const r1 = service.redeem(input);
    const r2 = service.redeem(input);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r2.idempotentHit).toBe(true);
    expect(r2.redemptionId).toBe(r1.redemptionId);
    expect(service.getBalance('stu-3', 'cls-1')).toBe(80);
    const logs = (
      db.prepare('SELECT COUNT(*) AS n FROM student_point_logs WHERE delta_points < 0').get() as { n: number }
    ).n;
    expect(logs).toBe(1);
  });

  it('幂等键复用到不同奖励：拒绝，不返回另一奖励的回执', () => {
    grant('stu-3', 'cls-1', 100);
    const r1 = service.redeem({
      studentId: 'stu-3',
      classId: 'cls-1',
      rewardId: 'free-activity-3',
      costPoints: 20,
      idempotencyKey: 'fa3:session-1',
    });
    const r2 = service.redeem({
      studentId: 'stu-3',
      classId: 'cls-1',
      rewardId: 'free-activity-4',
      costPoints: 20,
      idempotencyKey: 'fa3:session-1',
    });

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect(r2.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(service.getBalance('stu-3', 'cls-1')).toBe(80);
  });

  it('不同 idempotencyKey 可多次兑换，余额累加扣减', () => {
    grant('stu-4', 'cls-1', 100);
    service.redeem({
      studentId: 'stu-4',
      classId: 'cls-1',
      rewardId: 'free-activity-4',
      costPoints: 25,
      idempotencyKey: 'fa4:session-1',
    });
    service.redeem({
      studentId: 'stu-4',
      classId: 'cls-1',
      rewardId: 'free-activity-4',
      costPoints: 25,
      idempotencyKey: 'fa4:session-2',
    });
    expect(service.getBalance('stu-4', 'cls-1')).toBe(50);
  });

  it('维度隔离：只扣指定维度的学分，不影响其他维度', async () => {
    grant('stu-5', 'cls-1', 60, 'attendance');
    grant('stu-5', 'cls-1', 40, DEFAULT_REDEEM_DIMENSION);
    const r = service.redeem({
      studentId: 'stu-5',
      classId: 'cls-1',
      rewardId: 'free-activity-5',
      costPoints: 30,
      idempotencyKey: 'fa5:session-1',
    });
    expect(r.ok).toBe(true);
    await expect(ledger.getStudentTotalByDimension('stu-5', 'cls-1', 'attendance')).resolves.toBe(60);
    expect(service.getBalance('stu-5', 'cls-1')).toBe(10);
  });

  it('非法输入：costPoints <= 0 或字段缺失被拒绝', () => {
    const base = {
      studentId: 'stu-6',
      classId: 'cls-1',
      rewardId: 'r',
      costPoints: 10,
      idempotencyKey: 'k',
    };
    expect(service.redeem({ ...base, costPoints: 0 }).code).toBe('INVALID_INPUT');
    expect(service.redeem({ ...base, costPoints: -5 }).code).toBe('INVALID_INPUT');
    expect(service.redeem({ ...base, studentId: '' }).code).toBe('INVALID_INPUT');
    expect(service.redeem({ ...base, idempotencyKey: '' }).code).toBe('INVALID_INPUT');
  });

  it('我的兑换（G5）：只返回本人在指定班级的记录，按时间倒序', () => {
    grant('stu-mine', 'cls-1', 100);
    grant('stu-other', 'cls-1', 100);
    service.redeem({
      studentId: 'stu-mine',
      classId: 'cls-1',
      rewardId: 'r-mine-1',
      costPoints: 10,
      idempotencyKey: 'mine:1',
    });
    service.redeem({
      studentId: 'stu-mine',
      classId: 'cls-1',
      rewardId: 'r-mine-2',
      costPoints: 20,
      idempotencyKey: 'mine:2',
    });
    service.redeem({
      studentId: 'stu-other',
      classId: 'cls-1',
      rewardId: 'r-other',
      costPoints: 30,
      idempotencyKey: 'other:1',
    });

    const mine = service.getRedemptions('stu-mine', 'cls-1');
    expect(mine).toHaveLength(2);
    expect(mine.map((r) => r.rewardId).sort()).toEqual(['r-mine-1', 'r-mine-2']);
    expect(mine[0]).toMatchObject({ studentId: 'stu-mine', classId: 'cls-1', status: 'completed' });
    expect(typeof mine[0].costPoints).toBe('number');
    expect(typeof mine[0].createdAt).toBe('number');
    // 跨班级/跨学生隔离
    expect(service.getRedemptions('stu-mine', 'cls-other')).toHaveLength(0);
    expect(service.getRedemptions('stu-other', 'cls-1')).toHaveLength(1);
    // limit 钳制在 1..200，防滥用
    expect(service.getRedemptions('stu-mine', 'cls-1', 0)).toHaveLength(1);
    expect(service.getRedemptions('stu-mine', 'cls-1', 9999)).toHaveLength(2);
  });
});

describe('CreditRedemptionService — M2：每人限购 / 来源归因 / 履约触发 / 退款', () => {
  let db: betterSqlite3.Database;
  let ledger: PointsLedgerService;
  let catalog: RewardCatalogService;
  let service: CreditRedemptionService;

  beforeEach(() => {
    db = betterSqlite3(':memory:');
    db.exec(`
      CREATE TABLE student_point_logs (
        id TEXT PRIMARY KEY, student_id TEXT NOT NULL, class_id TEXT NOT NULL,
        dimension_id TEXT NOT NULL, plugin_id TEXT, delta_points REAL NOT NULL,
        reason TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE reward_redemptions (
        id TEXT PRIMARY KEY, student_id TEXT NOT NULL, class_id TEXT NOT NULL,
        reward_id TEXT NOT NULL, reward_name TEXT, cost_points REAL NOT NULL,
        idempotency_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'completed',
        point_log_id TEXT, balance_before REAL NOT NULL, balance_after REAL NOT NULL,
        actor_id TEXT, reason TEXT, created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX uq_reward_redemption_idem ON reward_redemptions(student_id, idempotency_key);
      CREATE TABLE reward_catalog (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, name_en TEXT, description TEXT, icon TEXT, color TEXT,
        cost_points REAL NOT NULL, stock INTEGER, redeemed_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active', eligibility_json TEXT, available_from INTEGER,
        available_until INTEGER, sort_order INTEGER NOT NULL DEFAULT 100, type TEXT NOT NULL DEFAULT 'generic',
        fulfillment_kind TEXT NOT NULL DEFAULT 'none', source_plugin_id TEXT, per_user_limit INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE credit_awards (
        id TEXT PRIMARY KEY, student_id TEXT NOT NULL, class_id TEXT NOT NULL, dimension_id TEXT NOT NULL,
        delta_points REAL NOT NULL, source TEXT NOT NULL, reason TEXT NOT NULL, idempotency_key TEXT NOT NULL,
        point_log_id TEXT NOT NULL, actor_id TEXT, created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX uq_credit_awards_idem ON credit_awards(student_id, idempotency_key);
      CREATE TABLE class_students (
        class_id TEXT NOT NULL, student_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
        PRIMARY KEY (class_id, student_id)
      );
      INSERT INTO class_students VALUES ('cls-1', 'stu-1', 0);
    `);
    ledger = new PointsLedgerService(db);
    catalog = new RewardCatalogService(db);
    service = new CreditRedemptionService(db, ledger, undefined, catalog);
    ledger.addPointsSync('stu-1', 'cls-1', DEFAULT_REDEEM_DIMENSION, 100, 'seed:grant');
  });

  it('每人限购（G7）：达到上限后拒绝', () => {
    catalog.create({ id: 'r-limit', name: '限量', costPoints: 10, perUserLimit: 1 });
    const r1 = service.redeem({ studentId: 'stu-1', classId: 'cls-1', rewardId: 'r-limit', idempotencyKey: 'k1' });
    expect(r1.ok).toBe(true);
    const r2 = service.redeem({ studentId: 'stu-1', classId: 'cls-1', rewardId: 'r-limit', idempotencyKey: 'k2' });
    expect(r2.ok).toBe(false);
    expect(r2.code).toBe('PER_USER_LIMIT');
  });

  it('来源归因（B8）：插件兑换的流水 plugin_id 与事件 source 正确', async () => {
    catalog.create({ id: 'r-src', name: '来源', costPoints: 5 });
    const published: Array<{ source: string }> = [];
    const publisher = { publish: async (e: { source: string }) => void published.push(e) };
    service = new CreditRedemptionService(db, ledger, undefined, catalog, { eventPublisher: publisher });
    const r = service.redeem({
      studentId: 'stu-1',
      classId: 'cls-1',
      rewardId: 'r-src',
      idempotencyKey: 'src1',
      source: 'plugin:ext-mall',
    });
    expect(r.ok).toBe(true);
    const log = db.prepare('SELECT plugin_id FROM student_point_logs WHERE id = ?').get(r.pointLogId) as {
      plugin_id: string;
    };
    expect(log.plugin_id).toBe('ext-mall');
    await Promise.resolve();
    expect(published[0].source).toBe('plugin:ext-mall');
  });

  it('履约触发（事务外）：kind !== none 时调用履约钩子；none 不触发', async () => {
    catalog.create({ id: 'r-ful', name: '交付', costPoints: 5, fulfillmentKind: 'pet-food' });
    catalog.create({ id: 'r-plain', name: '纯积分', costPoints: 5 });
    const calls: Array<{ redemptionId: string; kind: string }> = [];
    const hook = {
      start: (input: { redemptionId: string; kind: string }) => {
        calls.push(input);
      },
    };
    service = new CreditRedemptionService(db, ledger, undefined, catalog, { fulfillment: hook });
    const r = service.redeem({ studentId: 'stu-1', classId: 'cls-1', rewardId: 'r-ful', idempotencyKey: 'ful1' });
    expect(r.ok).toBe(true);
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ redemptionId: r.redemptionId, kind: 'pet-food' });

    // kind=none 的兑换不创建履约
    const r2 = service.redeem({ studentId: 'stu-1', classId: 'cls-1', rewardId: 'r-plain', idempotencyKey: 'plain1' });
    expect(r2.ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('退款（G4）：返还积分 + 回补库存 + 置 refunded；重复退款幂等', () => {
    catalog.create({ id: 'r-ref', name: '退款', costPoints: 30, stock: 5 });
    const award = new CreditAwardService(db, ledger);
    const refundCalls: string[] = [];
    const hook = {
      start: () => {},
      refund: async (id: string) => {
        refundCalls.push(id);
        return true;
      },
    };
    service = new CreditRedemptionService(db, ledger, undefined, catalog, {
      awardService: award,
      fulfillment: hook,
    });

    const r = service.redeem({ studentId: 'stu-1', classId: 'cls-1', rewardId: 'r-ref', idempotencyKey: 'ref1' });
    expect(r.ok).toBe(true);
    expect(service.getBalance('stu-1', 'cls-1')).toBe(70);
    expect((db.prepare('SELECT stock FROM reward_catalog WHERE id = ?').get('r-ref') as { stock: number }).stock).toBe(
      4,
    );

    const refund = service.refund({ redemptionId: r.redemptionId! });
    expect(refund.ok).toBe(true);
    expect(refund.refundedPoints).toBe(30);
    expect(service.getBalance('stu-1', 'cls-1')).toBe(100);
    expect((db.prepare('SELECT stock FROM reward_catalog WHERE id = ?').get('r-ref') as { stock: number }).stock).toBe(
      5,
    );
    const status = db.prepare('SELECT status FROM reward_redemptions WHERE id = ?').get(r.redemptionId) as {
      status: string;
    };
    expect(status.status).toBe('refunded');

    const again = service.refund({ redemptionId: r.redemptionId! });
    expect(again.idempotentHit).toBe(true);
    expect(service.getBalance('stu-1', 'cls-1')).toBe(100);
    expect((db.prepare('SELECT stock FROM reward_catalog WHERE id = ?').get('r-ref') as { stock: number }).stock).toBe(
      5,
    );
  });

  it('退款：未配置发放服务时拒绝', () => {
    catalog.create({ id: 'r-noref', name: '无退款', costPoints: 10 });
    const r = service.redeem({ studentId: 'stu-1', classId: 'cls-1', rewardId: 'r-noref', idempotencyKey: 'nr1' });
    expect(r.ok).toBe(true);
    const refund = service.refund({ redemptionId: r.redemptionId! });
    expect(refund.ok).toBe(false);
    expect(refund.code).toBe('NOT_CONFIGURED');
  });
});
