/**
 * 积分商城（Issue IL1B7P · M4）—— 第三方 ZIP 插件。
 *
 * 宿主只给「钱」与「货」的端口：`creditRedemption` / `rewardCatalog` /
 * `rewardCatalogAdmin`，加上名册的 `listStudentClasses` 用于解析 classId。
 * 插件自己不碰 SQL、不碰 reward_* 表，全部经宿主端口，因此：
 *  - 余额扣减、负流水、兑换记录仍由宿主的原子事务保证；
 *  - 商品归属（source_plugin_id）与发放来源由宿主强制注入为 `plugin:<id>`。
 *
 * 身份一律取自 `req.actor`（服务端会话），不接受客户端自报 studentId。
 */
import { IDatabaseToken } from '@openlearn/plugin-sdk';
import type { PluginApiRequest, PluginApiResponse, PluginContext } from '@openlearn/plugin-sdk';

type Json = Record<string, unknown>;

type DbLike = {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): unknown;
  };
};
type Ctx = PluginContext;

const CLASS_NOT_FOUND = 'CLASS_NOT_FOUND';

class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function ok(body: Json): PluginApiResponse {
  return { status: 200, body: { success: true, ...body } };
}

function fail(err: unknown): PluginApiResponse {
  if (err instanceof HttpError) {
    return { status: err.status, body: { success: false, code: err.code, error: err.message } };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { status: 400, body: { success: false, error: message } };
}

/** 把请求体里的白名单字段整理成目录 update 的 patch；未提供的不改。 */
function buildItemPatch(body: Json): Json {
  const patch: Json = {};
  for (const key of ['name', 'nameEn', 'description', 'icon', 'color', 'type', 'fulfillmentKind'] as const) {
    if (body[key] !== undefined) patch[key] = body[key];
  }
  if (body.costPoints !== undefined) patch.costPoints = Number(body.costPoints);
  if (body.stock !== undefined) patch.stock = body.stock === null ? null : Number(body.stock);
  if (body.perUserLimit !== undefined) {
    patch.perUserLimit = body.perUserLimit === null ? null : Number(body.perUserLimit);
  }
  return patch;
}

function requireServices(ctx: Ctx) {
  const redemption = ctx.services.creditRedemption;
  const catalog = ctx.services.rewardCatalog;
  const admin = ctx.services.rewardCatalogAdmin;
  const roster = ctx.services.roster;
  if (!redemption || !catalog || !admin || !roster) {
    const missing = [
      !redemption && 'creditRedemption',
      !catalog && 'rewardCatalog',
      !admin && 'rewardCatalogAdmin',
      !roster && 'roster',
    ].filter(Boolean);
    throw new HttpError(503, `商城依赖的宿主服务未就绪: ${missing.join(', ')}`);
  }
  return { redemption, catalog, admin, roster };
}

function studentIdOf(req: PluginApiRequest): string {
  const id = req.actor?.userId;
  if (!id) throw new HttpError(401, '需要学生会话');
  return String(id);
}

/**
 * 解析本次操作对应的班级：
 * - 显式传 classId 时必须是该生已加入的班级（避免用别人的班刷余额/兑换）；
 * - 未传时取该生第一个班级（按创建时间倒序）。
 */
async function resolveClassId(ctx: Ctx, studentId: string, requested?: unknown): Promise<string> {
  const { roster } = requireServices(ctx);
  const classes = await roster.listStudentClasses(studentId);
  if (!classes || classes.length === 0) {
    throw new HttpError(409, '你还没有加入任何班级，暂时无法使用积分商城', CLASS_NOT_FOUND);
  }
  if (typeof requested === 'string' && requested) {
    if (!classes.some((c) => c.id === requested)) {
      throw new HttpError(403, '该班级不属于当前学生', 'CLASS_FORBIDDEN');
    }
    return requested;
  }
  return classes[0].id;
}

function newIdempotencyKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return `mall-${c.randomUUID()}`;
  return `mall-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default {
  // ESM loader 要求默认导出同时带 manifest 与 activate（安装包里的 manifest.json 才是权威元数据）。
  manifest: {
    id: 'ext-points-mall',
    name: '积分商城',
    version: '0.1.0',
    main: 'index.js',
  },

  activate: async (ctx: Ctx) => {
    // 插件自有的商品清单：目录端口只能按 id 读、不能枚举，教师管理页要知道「本插件建过哪些」，
    // 因此建一张私有表记录（sql-guard 只允许插件前缀表，天然隔离）。
    const db = (await ctx.resolve(IDatabaseToken)) as DbLike;
    await ctx.db.ensureTable('owned_items', 'item_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL');
    const ownedTable = ctx.db.table('owned_items');
    const recordOwned = (id: string) => {
      db.prepare(`INSERT OR REPLACE INTO ${ownedTable} (item_id, created_at) VALUES (?, ?)`).run(id, Date.now());
    };
    const listOwnedIds = (): string[] => {
      const rows = db.prepare(`SELECT item_id FROM ${ownedTable} ORDER BY created_at DESC`).all() as Array<{
        item_id: string;
      }>;
      return rows.map((r) => r.item_id);
    };

    // ── 我的班级（学生）──────────────────────────────────────────────────
    ctx.http.get('/classes', async (req): Promise<PluginApiResponse> => {
      try {
        const { roster } = requireServices(ctx);
        const studentId = studentIdOf(req);
        const classes = await roster.listStudentClasses(studentId);
        return ok({ classes });
      } catch (err) {
        return fail(err);
      }
    });

    // ── 目录（学生 / 教师 / 管理员）──────────────────────────────────────
    ctx.http.get('/catalog', async (req): Promise<PluginApiResponse> => {
      try {
        const { catalog } = requireServices(ctx);
        const now = Number(req.query?.now) || Date.now();
        const items = await catalog.listAvailable(now);
        return ok({ items });
      } catch (err) {
        return fail(err);
      }
    });

    // ── 余额（学生，默认 reward_credit 维度）──────────────────────────────
    ctx.http.get('/balance', async (req): Promise<PluginApiResponse> => {
      try {
        const { redemption } = requireServices(ctx);
        const studentId = studentIdOf(req);
        const classId = await resolveClassId(ctx, studentId, req.query?.classId);
        const dimensionId = typeof req.query?.dimensionId === 'string' ? req.query.dimensionId : undefined;
        const balance = await Promise.resolve(redemption.getBalance(studentId, classId, dimensionId));
        return ok({ studentId, classId, balance, dimensionId: dimensionId ?? 'reward_credit' });
      } catch (err) {
        return fail(err);
      }
    });

    // ── 兑换（学生）──────────────────────────────────────────────────────
    ctx.http.post('/redeem', async (req): Promise<PluginApiResponse> => {
      try {
        const { redemption } = requireServices(ctx);
        const studentId = studentIdOf(req);
        const body = (req.body ?? {}) as Json;
        const rewardId = String(body.rewardId ?? '');
        if (!rewardId) throw new HttpError(400, 'rewardId 必填');
        const classId = await resolveClassId(ctx, studentId, body.classId);
        const idempotencyKey =
          typeof body.idempotencyKey === 'string' && body.idempotencyKey ? body.idempotencyKey : newIdempotencyKey();
        const result = await Promise.resolve(
          redemption.redeem({
            studentId,
            classId,
            rewardId,
            idempotencyKey,
            reason: typeof body.reason === 'string' ? body.reason : null,
            dimensionId: typeof body.dimensionId === 'string' ? body.dimensionId : undefined,
          }),
        );
        if (!result.ok) {
          return {
            status: 400,
            body: { success: false, code: result.code, error: result.message, balance: result.balanceBefore },
          };
        }
        return { status: 200, body: { success: true, ...result } };
      } catch (err) {
        return fail(err);
      }
    });

    // ── 我的兑换（学生）──────────────────────────────────────────────────
    ctx.http.get('/redemptions', async (req): Promise<PluginApiResponse> => {
      try {
        const { redemption } = requireServices(ctx);
        const studentId = studentIdOf(req);
        const classId = await resolveClassId(ctx, studentId, req.query?.classId);
        const limit = Number(req.query?.limit) || 30;
        const items = await Promise.resolve(redemption.getRedemptions(studentId, classId, limit));
        return ok({ classId, items });
      } catch (err) {
        return fail(err);
      }
    });

    // ── 商品管理（教师 / 管理员，仅限本插件自有的 source_plugin_id）──────
    ctx.http.post('/items', async (req): Promise<PluginApiResponse> => {
      try {
        const { admin } = requireServices(ctx);
        const body = (req.body ?? {}) as Json;
        const id = String(body.id ?? '');
        const name = String(body.name ?? '');
        const costPoints = Number(body.costPoints);
        if (!id || !name) throw new HttpError(400, 'id 与 name 必填');
        if (!Number.isFinite(costPoints) || costPoints <= 0) throw new HttpError(400, 'costPoints 必须为正数');
        const item = await Promise.resolve(
          admin.create({
            id,
            name,
            nameEn: body.nameEn as string | null | undefined,
            description: body.description as string | null | undefined,
            icon: body.icon as string | null | undefined,
            color: body.color as string | null | undefined,
            costPoints,
            stock: body.stock === undefined || body.stock === null ? null : Number(body.stock),
            type: body.type === undefined ? undefined : String(body.type),
            fulfillmentKind: body.fulfillmentKind === undefined ? undefined : String(body.fulfillmentKind),
            perUserLimit:
              body.perUserLimit === undefined || body.perUserLimit === null ? null : Number(body.perUserLimit),
          }),
        );
        recordOwned(id);
        return ok({ item });
      } catch (err) {
        return fail(err);
      }
    });

    // 教师管理页：本插件自建商品的完整清单（含下架），按 id 逐个读目录详情。
    ctx.http.get('/admin/items', async (): Promise<PluginApiResponse> => {
      try {
        const { catalog } = requireServices(ctx);
        const items: unknown[] = [];
        for (const id of listOwnedIds()) {
          const item = await Promise.resolve(catalog.getById(id));
          if (item) items.push(item);
        }
        return ok({ items });
      } catch (err) {
        return fail(err);
      }
    });

    // 教师管理页的更新入口：视图通道只支持 api.get/post，故用 POST 别名（与 PATCH 同一逻辑）。
    const updateItem = async (id: string, body: Json) => {
      const { admin } = requireServices(ctx);
      const patch = buildItemPatch(body);
      if (Object.keys(patch).length === 0) {
        throw new HttpError(400, '没有可更新字段');
      }
      const item = await Promise.resolve(admin.update(id, patch as never));
      if (!item) throw new HttpError(404, '商品不存在');
      return item;
    };

    ctx.http.post('/admin/items/:id/update', async (req): Promise<PluginApiResponse> => {
      try {
        return ok({ item: await updateItem(req.params.id, (req.body ?? {}) as Json) });
      } catch (err) {
        return fail(err);
      }
    });

    ctx.http.post('/admin/items/:id/status', async (req): Promise<PluginApiResponse> => {
      try {
        const { admin } = requireServices(ctx);
        const status = String(((req.body ?? {}) as Json).status ?? '');
        if (status !== 'active' && status !== 'inactive') throw new HttpError(400, 'status 必须是 active 或 inactive');
        const okRes = await Promise.resolve(admin.setStatus(req.params.id, status));
        if (!okRes) throw new HttpError(404, '商品不存在');
        return ok({ id: req.params.id, status });
      } catch (err) {
        return fail(err);
      }
    });

    ctx.http.patch('/items/:id', async (req): Promise<PluginApiResponse> => {
      try {
        const body = (req.body ?? {}) as Json;
        const patch = buildItemPatch(body);
        const { admin } = requireServices(ctx);
        const item = await Promise.resolve(admin.update(req.params.id, patch as never));
        if (!item) throw new HttpError(404, '商品不存在');
        return ok({ item });
      } catch (err) {
        return fail(err);
      }
    });
  },

  deactivate: async () => {
    // 路由由宿主按插件生命周期回收；商品保留（卸载不删除，避免兑换记录孤儿化）。
  },
};
