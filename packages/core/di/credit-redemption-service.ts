/**
 * 学分兑换扣减事务（设计 Q6=A / Q3=B / Q7=B 的产物）。
 *
 * 账户模型：不建"学分账户表"，余额由 student_point_logs 的 SUM(delta_points)
 * 推导。兑换 = 一条负 delta 流水 + 一条兑换记录，两者在**同一事务**内原子写入。
 *
 * 价格/库存权威（Q7=B）：传入 RewardCatalogService 时，价格由目录给出（不接受
 * 客户端自报），库存扣减、余额扣减、兑换记录在同一事务内完成，避免超卖/超支。
 * 不传 catalog 时退化为直接 costPoints 模式（兼容早期调用方与单测）。
 *
 * 并发安全：所有校验与写入放在 better-sqlite3 的 db.transaction() 中。
 * SQLite 单写者模型保证事务串行，不存在两个事务读到同一余额/库存的窗口。
 *
 * 幂等：唯一索引 (student_id, idempotency_key) + 事务内先查后写。重复兑换
 * 返回既有记录，不重复扣分（Q5 前端去重的后端对应保障）。
 */
import type { Database } from 'better-sqlite3';
import { v7 as uuidv7 } from 'uuid';
import { PointsLedgerService } from './points-ledger-service.js';
import { RewardCatalogService, type ResolveFailureCode } from './reward-catalog-service.js';
import { enqueueCompensation, type CreditEventPublisher, type SideEffectEnqueuer } from './credit-award-service.js';
import type { RefundRedemptionInput } from './interfaces.js';

/** 兑换扣减使用的默认学分维度；可被构造参数覆盖。 */
export const DEFAULT_REDEEM_DIMENSION = 'reward_credit';

export interface RedeemCreditInput {
  studentId: string;
  classId: string;
  /** 被兑换的自由活动/奖励 id */
  rewardId: string;
  /**
   * 兑换所需学分。传入 catalog 时**忽略此值**，以目录价格为准；
   * 未传 catalog 时必填且必须 > 0。
   */
  costPoints?: number;
  /** 幂等键：同一学生同一业务动作只扣一次（如 rewardId + 场次） */
  idempotencyKey: string;
  /** 操作者（学生本人或代操作的管理员），仅审计用 */
  actorId?: string | null;
  /** 兑换者角色，用于目录的 roles 资格判定 */
  role?: string | null;
  /** 兑换原因/备注 */
  reason?: string | null;
  /** 学分维度，默认 reward_credit */
  dimensionId?: string;
  /** 来源归因（B8）：默认 classroomflowserver；插件发起为 plugin:<id> */
  source?: string | null;
}

export type RedeemFailureCode =
  'INVALID_INPUT' | 'INSUFFICIENT_CREDITS' | 'IDEMPOTENCY_KEY_CONFLICT' | ResolveFailureCode;

export interface RedeemResult {
  ok: boolean;
  /** 失败码（ok=false 时必有） */
  code?: RedeemFailureCode;
  message?: string;
  /** 成功时返回 */
  redemptionId?: string;
  pointLogId?: string;
  balanceBefore?: number;
  balanceAfter?: number;
  /** 实际扣减学分（来自目录或入参） */
  costPoints?: number;
  /** 命中幂等键、返回既有记录时为 true */
  idempotentHit?: boolean;
}

interface RedemptionRow {
  id: string;
  class_id: string;
  reward_id: string;
  balance_before: number;
  balance_after: number;
  cost_points: number;
  point_log_id: string | null;
}

/** 履约触发钩子（M2）：兑换事务提交后异步创建/分发履约，不阻塞资金事务。 */
export interface RedemptionFulfillmentHook {
  start(input: {
    redemptionId: string;
    rewardId: string;
    studentId: string;
    classId: string;
    kind: string;
    sourcePluginId?: string | null;
    payload?: unknown;
  }): unknown;
  refund?(redemptionId: string): Promise<boolean>;
}

/** 统一发放服务结构端口：退款返分走它，保证单一来源口径与幂等。 */
export interface RefundAwardPort {
  award(input: {
    studentId: string;
    classId: string;
    dimensionId: string;
    deltaPoints: number;
    source: string;
    idempotencyKey: string;
    reason: string;
    actorId?: string | null;
  }): {
    ok: boolean;
    code?: string;
    message?: string;
    pointLogId?: string;
    balanceAfter?: number;
    idempotentHit?: boolean;
  };
}

export interface RefundResult {
  ok: boolean;
  code?: string;
  message?: string;
  refundedPoints?: number;
  balanceAfter?: number;
  idempotentHit?: boolean;
}

export class CreditRedemptionService {
  private db: Database;
  private ledger: PointsLedgerService;
  private catalog?: RewardCatalogService;
  private defaultDimension: string;
  private eventPublisher?: CreditEventPublisher;
  private enqueuer?: SideEffectEnqueuer;
  private fulfillment?: RedemptionFulfillmentHook;
  private awardService?: RefundAwardPort;

  constructor(
    db: Database,
    ledger: PointsLedgerService,
    defaultDimension = DEFAULT_REDEEM_DIMENSION,
    catalog?: RewardCatalogService,
    deps?: {
      eventPublisher?: CreditEventPublisher;
      sideEffectEnqueuer?: SideEffectEnqueuer;
      fulfillment?: RedemptionFulfillmentHook;
      awardService?: RefundAwardPort;
    },
  ) {
    this.db = db;
    this.ledger = ledger;
    this.defaultDimension = defaultDimension;
    this.catalog = catalog;
    this.eventPublisher = deps?.eventPublisher;
    this.enqueuer = deps?.sideEffectEnqueuer;
    this.fulfillment = deps?.fulfillment;
    this.awardService = deps?.awardService;
  }

  /** 事件来源（保留 plugin:<id> 全名）；空值回落 classroomflowserver。 */
  private static normalizeSource(source?: string | null): string {
    return source && source.trim() ? source.trim() : 'classroomflowserver';
  }

  /** 流水 plugin_id：插件来源去掉 plugin: 前缀，其余原样（B8 归因）。 */
  private static pluginIdFromSource(source?: string | null): string {
    const s = CreditRedemptionService.normalizeSource(source);
    return s.startsWith('plugin:') ? s.slice(7) : s;
  }

  /**
   * 兑换扣减。同步执行（better-sqlite3 事务为同步）；外层门面可用 async 包装。
   */
  redeem(input: RedeemCreditInput): RedeemResult {
    const dim = input.dimensionId || this.defaultDimension;

    if (!input.studentId || !input.classId || !input.rewardId || !input.idempotencyKey) {
      return { ok: false, code: 'INVALID_INPUT', message: 'studentId, classId, rewardId, idempotencyKey 必填' };
    }
    // 无目录时，costPoints 必须由调用方给出且为正
    if (!this.catalog && (!Number.isFinite(input.costPoints) || (input.costPoints ?? 0) <= 0)) {
      return { ok: false, code: 'INVALID_INPUT', message: '未配置目录时 costPoints 必填且必须为正数' };
    }

    const now = Date.now();
    const redemptionId = `red_${uuidv7()}`;
    // 目录项的履约配置（事务内解析后带出，事务外触发交付）
    let resolvedKind = 'none';
    let resolvedSource: string | null = null;

    // 事务：幂等 → 余额/目录校验 → 负流水 → 兑换记录 → 库存扣减，全成或全败。
    const tx = this.db.transaction((): RedeemResult => {
      // 1. 幂等：同键已兑换则直接返回既有记录
      const existing = this.db
        .prepare(
          `SELECT id, class_id, reward_id, balance_before, balance_after, cost_points, point_log_id
             FROM reward_redemptions WHERE student_id = ? AND idempotency_key = ?`,
        )
        .get(input.studentId, input.idempotencyKey) as RedemptionRow | undefined;
      if (existing) {
        // 同键复用但换了奖励/班级：说明客户端把幂等键用串了。否则会出现
        // 「兑换 B 却拿到 A 的成功回执」，前端误以为 B 已到账。
        if (existing.class_id !== input.classId || existing.reward_id !== input.rewardId) {
          return {
            ok: false,
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            message: '幂等键已用于不同的兑换请求，拒绝复用',
          };
        }
        return {
          ok: true,
          idempotentHit: true,
          redemptionId: existing.id,
          pointLogId: existing.point_log_id ?? undefined,
          balanceBefore: existing.balance_before,
          balanceAfter: existing.balance_after,
          costPoints: existing.cost_points,
        };
      }

      // 2. 读余额（同一事务内，单写者模型下无超支窗口）
      const balanceRow = this.db
        .prepare(
          `SELECT COALESCE(SUM(delta_points), 0) AS balance
             FROM student_point_logs
            WHERE student_id = ? AND class_id = ? AND dimension_id = ?`,
        )
        .get(input.studentId, input.classId, dim) as { balance: number };
      const balanceBefore = balanceRow.balance;

      // 3. 目录校验 + 权威定价（库存校验也在此，库存扣减在步骤 5）
      let costPoints = input.costPoints!;
      let rewardName = input.rewardId;
      if (this.catalog) {
        const resolved = this.catalog.resolveForRedeem(input.rewardId, {
          classId: input.classId,
          studentId: input.studentId,
          role: input.role ?? null,
          balance: balanceBefore,
          now,
        });
        if (!resolved.ok) {
          return { ok: false, code: resolved.code, message: resolved.message, balanceBefore };
        }
        costPoints = resolved.costPoints!;
        rewardName = resolved.item?.name ?? input.rewardId;
        resolvedKind = resolved.item?.fulfillmentKind ?? 'none';
        resolvedSource = resolved.item?.sourcePluginId ?? null;
      }

      if (balanceBefore < costPoints) {
        return {
          ok: false,
          code: 'INSUFFICIENT_CREDITS',
          message: `学分不足：余额 ${balanceBefore}，需要 ${costPoints}`,
          balanceBefore,
        };
      }

      // 4. 写负 delta 流水（复用 ledger 的同步写入器，含 pt_ 前缀与审计字段）
      const logItem = this.ledger.addPointsSync(
        input.studentId,
        input.classId,
        dim,
        -costPoints,
        `redeem:${input.rewardId}`,
        CreditRedemptionService.pluginIdFromSource(input.source),
      );
      const balanceAfter = balanceBefore - costPoints;

      // 5. 写兑换记录（含前后余额快照，便于争议追溯）
      this.db
        .prepare(
          `INSERT INTO reward_redemptions (
             id, student_id, class_id, reward_id, reward_name, cost_points,
             idempotency_key, status, point_log_id, balance_before, balance_after,
             actor_id, reason, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          redemptionId,
          input.studentId,
          input.classId,
          input.rewardId,
          rewardName,
          costPoints,
          input.idempotencyKey,
          logItem.id,
          balanceBefore,
          balanceAfter,
          input.actorId ?? null,
          input.reason ?? null,
          now,
        );

      // 6. 库存扣减（同一事务内，与余额扣减同成同败，杜绝超卖）
      if (this.catalog && !this.catalog.consumeStock(input.rewardId)) {
        // 理论上步骤 3 已校验库存；此处兜底（如并发下另一连接刚扣空）
        throw new Error(`[CreditRedemption] 库存扣减失败：${input.rewardId}`);
      }

      return {
        ok: true,
        redemptionId,
        pointLogId: logItem.id,
        balanceBefore,
        balanceAfter,
        costPoints,
      };
    });

    const result = tx();
    if (!result.ok || result.idempotentHit) return result;

    // 履约（事务外）：钱已原子扣完，交付异步补；失败由履约服务自持重试 / 退款兜底。
    if (resolvedKind && resolvedKind !== 'none' && this.fulfillment) {
      try {
        void Promise.resolve(
          this.fulfillment.start({
            redemptionId: result.redemptionId!,
            rewardId: input.rewardId,
            studentId: input.studentId,
            classId: input.classId,
            kind: resolvedKind,
            sourcePluginId: resolvedSource,
          }),
        ).catch((err) => console.warn('[credit-redemption] 履约启动失败', err));
      } catch (err) {
        console.warn('[credit-redemption] 履约启动失败', err);
      }
    }

    if (!this.eventPublisher) return result;

    const event = {
      id: result.redemptionId!,
      type: 'reward.redeemed',
      source: CreditRedemptionService.normalizeSource(input.source),
      payload: {
        redemptionId: result.redemptionId,
        studentId: input.studentId,
        classId: input.classId,
        rewardId: input.rewardId,
        costPoints: result.costPoints,
        balanceAfter: result.balanceAfter,
      },
      timestamp: now,
    };
    void this.eventPublisher.publish(event).catch((publishError) => {
      console.warn('[credit-redemption] reward.redeemed 发布失败，转入补偿队列', publishError);
      enqueueCompensation(
        this.enqueuer,
        {
          source: 'reward.redeemed',
          op: 'emitEvent',
          bizKey: `reward.redeemed:${result.redemptionId}`,
          payload: event,
          correlationId: result.redemptionId!,
        },
        'credit-redemption',
      );
    });
    return result;
  }

  /** 我的兑换（G5）：按班级倒序列出本人兑换记录。studentId 由调用方从会话派生。 */
  getRedemptions(
    studentId: string,
    classId: string,
    limit = 50,
  ): Array<{
    id: string;
    studentId: string;
    classId: string;
    rewardId: string;
    rewardName: string | null;
    costPoints: number;
    status: string;
    balanceBefore: number;
    balanceAfter: number;
    createdAt: number;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, student_id, class_id, reward_id, reward_name, cost_points,
                status, balance_before, balance_after, created_at
           FROM reward_redemptions
          WHERE student_id = ? AND class_id = ?
          ORDER BY created_at DESC
          LIMIT ?`,
      )
      .all(studentId, classId, Math.max(1, Math.min(200, limit))) as Array<{
      id: string;
      student_id: string;
      class_id: string;
      reward_id: string;
      reward_name: string | null;
      cost_points: number;
      status: string;
      balance_before: number;
      balance_after: number;
      created_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      studentId: r.student_id,
      classId: r.class_id,
      rewardId: r.reward_id,
      rewardName: r.reward_name,
      costPoints: r.cost_points,
      status: r.status,
      balanceBefore: r.balance_before,
      balanceAfter: r.balance_after,
      createdAt: r.created_at,
    }));
  }

  /**
   * 退款（G4）：返还积分 + 回补库存 + 回收履约。
   *
   * 返分走统一发放服务（source='reward_refund'，幂等键 refund:<redemptionId>），
   * 保证「同一兑换只退一次分」；库存回补与状态改写放在一个条件事务里，
   * 只有真正把 status 从非 refunded 改成 refunded 的那次才回补，杜绝重复退款重复补库存。
   *
   * 退款是补偿动作，不重放兑换事务：交付状态由履约服务独立回收（best-effort）。
   */
  refund(input: RefundRedemptionInput): RefundResult {
    const { redemptionId } = input;
    if (!redemptionId) return { ok: false, code: 'INVALID_INPUT', message: 'redemptionId 必填' };

    const row = this.db
      .prepare(
        `SELECT id, student_id, class_id, reward_id, status, cost_points, point_log_id
           FROM reward_redemptions WHERE id = ?`,
      )
      .get(redemptionId) as
      | {
          id: string;
          student_id: string;
          class_id: string;
          reward_id: string;
          status: string;
          cost_points: number;
          point_log_id: string | null;
        }
      | undefined;
    if (!row) return { ok: false, code: 'REDEMPTION_NOT_FOUND', message: '兑换记录不存在' };
    if (row.status === 'refunded') {
      return { ok: true, idempotentHit: true, refundedPoints: row.cost_points };
    }
    if (!this.awardService) {
      return { ok: false, code: 'NOT_CONFIGURED', message: '未配置发放服务，无法退款' };
    }

    // 以负流水的维度与金额为准（兑换可能不在默认维度）。
    let dimensionId = this.defaultDimension;
    let refundPoints = row.cost_points;
    if (row.point_log_id) {
      const log = this.db
        .prepare('SELECT dimension_id, delta_points FROM student_point_logs WHERE id = ?')
        .get(row.point_log_id) as { dimension_id: string; delta_points: number } | undefined;
      if (log) {
        dimensionId = log.dimension_id;
        refundPoints = -log.delta_points;
      }
    }
    if (refundPoints <= 0) {
      return { ok: false, code: 'INVALID_STATE', message: '无可退款的扣减流水' };
    }

    const award = this.awardService.award({
      studentId: row.student_id,
      classId: row.class_id,
      dimensionId,
      deltaPoints: refundPoints,
      source: 'reward_refund',
      idempotencyKey: `refund:${redemptionId}`,
      reason: `兑换退款：${row.reward_id}`,
      actorId: input.actorId ?? null,
    });
    if (!award.ok && !award.idempotentHit) {
      return { ok: false, code: award.code, message: award.message };
    }

    // 标记退款 + 回补库存：仅首次真正改写时回补。
    const didMark = this.db.transaction(() => {
      const info = this.db
        .prepare(`UPDATE reward_redemptions SET status = 'refunded' WHERE id = ? AND status != 'refunded'`)
        .run(redemptionId);
      if (info.changes > 0 && this.catalog) this.catalog.restoreStock(row.reward_id);
      return info.changes > 0;
    })();

    // 回收履约（best-effort，异步，不阻塞退款结果）。
    if (didMark && this.fulfillment?.refund) {
      void Promise.resolve(this.fulfillment.refund(redemptionId)).catch((err) =>
        console.warn('[credit-redemption] 履约退款失败', err),
      );
    }

    if (didMark && this.eventPublisher) {
      const refundEvent = {
        id: `reward.refunded:${redemptionId}`,
        type: 'reward.refunded',
        source: 'classroomflowserver',
        payload: {
          redemptionId,
          studentId: row.student_id,
          classId: row.class_id,
          rewardId: row.reward_id,
          refundedPoints: refundPoints,
          balanceAfter: award.balanceAfter,
        },
        timestamp: Date.now(),
      };
      void this.eventPublisher
        .publish(refundEvent)
        .catch((err) => console.warn('[credit-redemption] reward.refunded 发布失败', err));
    }

    return {
      ok: true,
      refundedPoints: refundPoints,
      balanceAfter: award.balanceAfter,
      idempotentHit: !didMark,
    };
  }

  /** 查询某学生当前可用余额（供门面 credits/summary 复用） */
  getBalance(studentId: string, classId: string, dimensionId?: string): number {
    const dim = dimensionId || this.defaultDimension;
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(delta_points), 0) AS balance
           FROM student_point_logs
          WHERE student_id = ? AND class_id = ? AND dimension_id = ?`,
      )
      .get(studentId, classId, dim) as { balance: number };
    return row.balance;
  }
}
