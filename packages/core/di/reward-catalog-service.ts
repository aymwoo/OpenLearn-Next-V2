/**
 * 奖励/自由活动目录服务（设计 Q7=B）。
 *
 * 目录是兑换价格、库存、上下架、资格、有效期的唯一权威。兑换时由服务端从
 * 目录读取这些字段，不接受客户端自报价格，防止「自报 1 分兑换高价奖品」。
 *
 * 库存扣减与余额扣减必须在同一事务内（否则会超卖），因此consumeStock()
 * 只提供「在外部事务内执行」的同步操作，由 CreditRedemptionService 调用。
 */
import type { Database } from 'better-sqlite3';

export interface RewardEligibility {
  /** 兑换者在该学分维度的最低余额 */
  minPoints?: number;
  /** 允许兑换的角色（actor role，如 teacher/student）；空表示不限 */
  roles?: string[];
  /** 允许兑换的班级 id；空表示不限 */
  classIds?: string[];
}

export interface RewardItem {
  id: string;
  name: string;
  nameEn: string | null;
  description: string | null;
  icon: string | null;
  color: string | null;
  costPoints: number;
  stock: number | null;
  redeemedCount: number;
  status: 'active' | 'inactive';
  eligibility: RewardEligibility | null;
  availableFrom: number | null;
  availableUntil: number | null;
  sortOrder: number;
  /** 奖励类型（generic / virtual / physical / permission / unlock ...） */
  type: string;
  /** 履约方式：none | plugin | manual；与履约器 kind 对应 */
  fulfillmentKind: string;
  /** 商品归属：NULL = 宿主商品；非空 = 由该插件创建 */
  sourcePluginId: string | null;
  /** 每人限购：NULL = 不限 */
  perUserLimit: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateRewardInput {
  id: string;
  name: string;
  nameEn?: string | null;
  description?: string | null;
  icon?: string | null;
  color?: string | null;
  costPoints: number;
  stock?: number | null;
  eligibility?: RewardEligibility | null;
  availableFrom?: number | null;
  availableUntil?: number | null;
  sortOrder?: number;
  type?: string;
  fulfillmentKind?: string;
  /** 由受管写端口按调用方注入；普通 create 调用可不传 */
  sourcePluginId?: string | null;
  perUserLimit?: number | null;
}

export type ResolveFailureCode =
  | 'REWARD_NOT_FOUND'
  | 'REWARD_INACTIVE'
  | 'REWARD_EXPIRED'
  | 'REWARD_NOT_STARTED'
  | 'OUT_OF_STOCK'
  | 'NOT_ELIGIBLE'
  | 'PER_USER_LIMIT';

export interface ResolveResult {
  ok: boolean;
  code?: ResolveFailureCode;
  message?: string;
  /** 权威价格（来自目录，非客户端） */
  costPoints?: number;
  item?: RewardItem;
}

export interface ResolveContext {
  classId: string;
  /** 兑换者 id（用于每人限购判定） */
  studentId?: string;
  /** 兑换者角色（用于 roles 资格判定） */
  role?: string | null;
  /** 兑换者在学分维度的当前余额（用于 minPoints 资格判定） */
  balance: number;
  now?: number;
}

export class RewardCatalogService {
  constructor(private db: Database) {}

  create(input: CreateRewardInput): RewardItem {
    if (!input.id || !input.name || !Number.isFinite(input.costPoints) || input.costPoints <= 0) {
      throw new Error('id, name 必填，costPoints 必须为正数');
    }
    // 库存/有效期直接参与发放判定，NaN 会被当成「无限制」，必须在入口拒绝。
    if (input.stock !== null && input.stock !== undefined && (!Number.isInteger(input.stock) || input.stock < 0)) {
      throw new Error('stock 必须为非负整数或 null');
    }
    for (const [label, value] of [
      ['availableFrom', input.availableFrom],
      ['availableUntil', input.availableUntil],
      ['sortOrder', input.sortOrder],
    ] as const) {
      if (value !== null && value !== undefined && !Number.isFinite(value)) {
        throw new Error(`${label} 必须为有限数值或 null`);
      }
    }
    if (input.availableFrom != null && input.availableUntil != null && input.availableUntil <= input.availableFrom) {
      throw new Error('availableUntil 必须晚于 availableFrom');
    }
    const now = Date.now();
    if (input.perUserLimit !== null && input.perUserLimit !== undefined) {
      if (!Number.isInteger(input.perUserLimit) || input.perUserLimit < 1) {
        throw new Error('perUserLimit 必须为正整数或 null');
      }
    }
    this.db
      .prepare(
        `INSERT INTO reward_catalog (
           id, name, name_en, description, icon, color, cost_points, stock,
           redeemed_count, status, eligibility_json, available_from, available_until,
           sort_order, type, fulfillment_kind, source_plugin_id, per_user_limit,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.name,
        input.nameEn ?? null,
        input.description ?? null,
        input.icon ?? null,
        input.color ?? null,
        input.costPoints,
        input.stock ?? null,
        input.eligibility ? JSON.stringify(input.eligibility) : null,
        input.availableFrom ?? null,
        input.availableUntil ?? null,
        input.sortOrder ?? 100,
        input.type ?? 'generic',
        input.fulfillmentKind ?? 'none',
        input.sourcePluginId ?? null,
        input.perUserLimit ?? null,
        now,
        now,
      );
    return this.getById(input.id)!;
  }

  /** 更新目录项（G6）：只接受白名单字段，未提供的字段保持不变。 */
  update(id: string, patch: Partial<CreateRewardInput>): RewardItem | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const sets: string[] = [];
    const values: unknown[] = [];
    const push = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      values.push(value);
    };
    if (patch.name !== undefined) push('name', patch.name);
    if (patch.nameEn !== undefined) push('name_en', patch.nameEn ?? null);
    if (patch.description !== undefined) push('description', patch.description ?? null);
    if (patch.icon !== undefined) push('icon', patch.icon ?? null);
    if (patch.color !== undefined) push('color', patch.color ?? null);
    if (patch.costPoints !== undefined) {
      if (!Number.isFinite(patch.costPoints) || patch.costPoints <= 0) throw new Error('costPoints 必须为正数');
      push('cost_points', patch.costPoints);
    }
    if (patch.stock !== undefined) {
      if (patch.stock !== null && (!Number.isInteger(patch.stock) || patch.stock < 0)) {
        throw new Error('stock 必须为非负整数或 null');
      }
      push('stock', patch.stock ?? null);
    }
    if (patch.eligibility !== undefined) {
      push('eligibility_json', patch.eligibility ? JSON.stringify(patch.eligibility) : null);
    }
    if (patch.availableFrom !== undefined) push('available_from', patch.availableFrom ?? null);
    if (patch.availableUntil !== undefined) push('available_until', patch.availableUntil ?? null);
    if (patch.sortOrder !== undefined) push('sort_order', patch.sortOrder);
    if (patch.type !== undefined) push('type', patch.type);
    if (patch.fulfillmentKind !== undefined) push('fulfillment_kind', patch.fulfillmentKind);
    if (patch.perUserLimit !== undefined) {
      if (patch.perUserLimit !== null && (!Number.isInteger(patch.perUserLimit) || patch.perUserLimit < 1)) {
        throw new Error('perUserLimit 必须为正整数或 null');
      }
      push('per_user_limit', patch.perUserLimit ?? null);
    }
    if (sets.length === 0) return existing;
    sets.push('updated_at = ?');
    values.push(Date.now());
    values.push(id);
    this.db.prepare(`UPDATE reward_catalog SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    return this.getById(id);
  }

  getById(id: string): RewardItem | null {
    const row = this.db.prepare('SELECT * FROM reward_catalog WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    return row ? this.map(row) : null;
  }

  /** 仅上架且有效期内的目录项（裸列表，不做资格判定） */
  listAvailable(now = Date.now()): RewardItem[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM reward_catalog
          WHERE status = 'active'
            AND (available_from IS NULL OR available_from <= ?)
            AND (available_until IS NULL OR available_until >= ?)
          ORDER BY sort_order ASC, created_at ASC`,
      )
      .all(now, now) as Record<string, unknown>[];
    return rows.map((r) => this.map(r));
  }

  setStatus(id: string, status: 'active' | 'inactive'): boolean {
    const info = this.db
      .prepare('UPDATE reward_catalog SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, Date.now(), id);
    return info.changes > 0;
  }

  /**
   * 兑换前校验并返回权威价格。供 CreditRedemptionService 在同一事务内调用。
   * 不做库存扣减（由 consumeStock 负责），但在此校验库存 > 0。
   */
  resolveForRedeem(rewardId: string, ctx: ResolveContext): ResolveResult {
    const item = this.getById(rewardId);
    if (!item) return { ok: false, code: 'REWARD_NOT_FOUND', message: `奖励 "${rewardId}" 不存在` };
    if (item.status !== 'active') return { ok: false, code: 'REWARD_INACTIVE', message: '奖励已下架' };

    const now = ctx.now ?? Date.now();
    if (item.availableFrom && now < item.availableFrom) {
      return { ok: false, code: 'REWARD_NOT_STARTED', message: '兑换尚未开始' };
    }
    if (item.availableUntil && now > item.availableUntil) {
      return { ok: false, code: 'REWARD_EXPIRED', message: '兑换已结束' };
    }
    if (item.stock !== null && item.stock <= 0) {
      return { ok: false, code: 'OUT_OF_STOCK', message: '库存不足' };
    }

    if (item.eligibility) {
      const e = item.eligibility;
      if (e.minPoints !== undefined && ctx.balance < e.minPoints) {
        return { ok: false, code: 'NOT_ELIGIBLE', message: `需要至少 ${e.minPoints} 学分方可兑换` };
      }
      if (e.roles && e.roles.length > 0 && (!ctx.role || !e.roles.includes(ctx.role))) {
        return { ok: false, code: 'NOT_ELIGIBLE', message: '当前角色不可兑换' };
      }
      if (e.classIds && e.classIds.length > 0 && !e.classIds.includes(ctx.classId)) {
        return { ok: false, code: 'NOT_ELIGIBLE', message: '当前班级不可兑换' };
      }
    }

    // 每人限购（G7）：以未退款的兑换记录计数，重复兑换到上限后拒绝。
    if (item.perUserLimit !== null && item.perUserLimit !== undefined && ctx.studentId) {
      const redeemed = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM reward_redemptions
            WHERE student_id = ? AND reward_id = ? AND status != 'refunded'`,
        )
        .get(ctx.studentId, rewardId) as { n: number };
      if (redeemed.n >= item.perUserLimit) {
        return { ok: false, code: 'PER_USER_LIMIT', message: `该商品每人限兑 ${item.perUserLimit} 次` };
      }
    }

    return { ok: true, costPoints: item.costPoints, item };
  }

  /** 在外部事务内扣减库存 + 累加已兑换数。返回是否仍有库存。 */
  consumeStock(rewardId: string): boolean {
    const item = this.getById(rewardId);
    if (!item) return false;
    if (item.stock !== null && item.stock <= 0) return false;
    if (item.stock !== null) {
      this.db
        .prepare(
          'UPDATE reward_catalog SET stock = stock - 1, redeemed_count = redeemed_count + 1, updated_at = ? WHERE id = ?',
        )
        .run(Date.now(), rewardId);
    } else {
      this.db
        .prepare('UPDATE reward_catalog SET redeemed_count = redeemed_count + 1, updated_at = ? WHERE id = ?')
        .run(Date.now(), rewardId);
    }
    return true;
  }

  /** 退款时回补库存并回退已兑换数（与 consumeStock 对称，best-effort）。 */
  restoreStock(rewardId: string): void {
    const item = this.getById(rewardId);
    if (!item) return;
    if (item.stock !== null) {
      this.db
        .prepare(
          'UPDATE reward_catalog SET stock = stock + 1, redeemed_count = MAX(0, redeemed_count - 1), updated_at = ? WHERE id = ?',
        )
        .run(Date.now(), rewardId);
    } else {
      this.db
        .prepare('UPDATE reward_catalog SET redeemed_count = MAX(0, redeemed_count - 1), updated_at = ? WHERE id = ?')
        .run(Date.now(), rewardId);
    }
  }

  private map(r: Record<string, unknown>): RewardItem {
    let eligibility: RewardEligibility | null = null;
    if (typeof r.eligibility_json === 'string') {
      try {
        eligibility = JSON.parse(r.eligibility_json) as RewardEligibility;
      } catch {
        eligibility = null;
      }
    }
    return {
      id: r.id as string,
      name: r.name as string,
      nameEn: (r.name_en as string | null) ?? null,
      description: (r.description as string | null) ?? null,
      icon: (r.icon as string | null) ?? null,
      color: (r.color as string | null) ?? null,
      costPoints: r.cost_points as number,
      stock: (r.stock as number | null) ?? null,
      redeemedCount: (r.redeemed_count as number) ?? 0,
      status: (r.status as 'active' | 'inactive') ?? 'active',
      eligibility,
      availableFrom: (r.available_from as number | null) ?? null,
      availableUntil: (r.available_until as number | null) ?? null,
      sortOrder: (r.sort_order as number) ?? 100,
      type: (r.type as string) ?? 'generic',
      fulfillmentKind: (r.fulfillment_kind as string) ?? 'none',
      sourcePluginId: (r.source_plugin_id as string | null) ?? null,
      perUserLimit: (r.per_user_limit as number | null) ?? null,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
    };
  }
}
