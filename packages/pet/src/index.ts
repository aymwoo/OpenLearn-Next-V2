/**
 * 电子宠物（Issue IL1B7P · M5）—— 积分商城的第一件可插拔内容。
 *
 * 它演示 M2/M3 接缝的完整用法：
 *  - 商品：通过 `rewardCatalogAdmin` 注册 3 个自有商品（`fulfillmentKind = pet-item`）；
 *  - 履约：通过 `rewardFulfillmentRegistry` 注册 `pet-item` 履约器，兑换成功后由宿主异步调用；
 *  - 私有数据：`ctx.db.ensureTable` 建自己的表，读写用 `ctx.db.table()` 前缀名，
 *    并实现 `onStudentExport` / `onStudentDelete`（学生数据导出/删除）。
 *
 * 宿主不需要为这份内容改任何一行代码。
 */
import { IDatabaseToken } from '@openlearn/plugin-sdk';
import type { PluginApiRequest, PluginApiResponse, PluginContext } from '@openlearn/plugin-sdk';

type Json = Record<string, unknown>;
type Ctx = PluginContext;
type DbLike = {
  prepare(sql: string): {
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): unknown;
  };
};

const FULFILL_KIND = 'pet-item';

const PET_ITEMS = [
  { id: 'pet-food', name: '宠物粮', description: '饥饿 +20，心情 +5', costPoints: 10, icon: '🍖' },
  { id: 'pet-toy', name: '逗猫棒', description: '心情 +20，饥饿 −5', costPoints: 15, icon: '🧶' },
  { id: 'pet-evolve', name: '进化石', description: '等级 +1', costPoints: 80, icon: '💎', perUserLimit: 3 },
] as const;

const ITEM_BY_ID = new Map<string, (typeof PET_ITEMS)[number]>(PET_ITEMS.map((item) => [item.id, item]));

/**
 * 生命周期钩子没有 ctx 参数，activate 时把表句柄存到这里供导出/删除使用。
 * （插件在宿主进程内单实例；停用后钩子不再被调用。）
 */
let EXPORT_STORE: PetStore | null = null;

class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fail(err: unknown): PluginApiResponse {
  if (err instanceof HttpError) {
    return { status: err.status, body: { success: false, code: err.code, error: err.message } };
  }
  return { status: 400, body: { success: false, error: err instanceof Error ? err.message : String(err) } };
}

function ok(body: Json): PluginApiResponse {
  return { status: 200, body: { success: true, ...body } };
}

interface PetState {
  studentId: string;
  name: string;
  level: number;
  hunger: number;
  happiness: number;
  xp: number;
  updatedAt: number;
}

interface InventoryRow {
  itemId: string;
  quantity: number;
}

/** 插件在 activate 时捕获的私有表句柄，供 HTTP 路由与生命周期钩子共用。 */
interface PetStore {
  db: DbLike;
  stateTable: string;
  inventoryTable: string;
}

function readState(store: PetStore, studentId: string): PetState | null {
  const row = store.db
    .prepare(
      `SELECT student_id, name, level, hunger, happiness, xp, updated_at FROM ${store.stateTable} WHERE student_id = ?`,
    )
    .get(studentId) as
    | {
        student_id: string;
        name: string;
        level: number;
        hunger: number;
        happiness: number;
        xp: number;
        updated_at: number;
      }
    | undefined;
  if (!row) return null;
  return {
    studentId: row.student_id,
    name: row.name,
    level: Number(row.level),
    hunger: Number(row.hunger),
    happiness: Number(row.happiness),
    xp: Number(row.xp),
    updatedAt: Number(row.updated_at),
  };
}

function ensureState(store: PetStore, studentId: string): PetState {
  const existing = readState(store, studentId);
  if (existing) return existing;
  const now = Date.now();
  store.db
    .prepare(
      `INSERT INTO ${store.stateTable} (student_id, name, level, hunger, happiness, xp, updated_at)
       VALUES (?, '小团子', 1, 50, 50, 0, ?)`,
    )
    .run(studentId, now);
  return readState(store, studentId)!;
}

function listInventory(store: PetStore, studentId: string): InventoryRow[] {
  const rows = store.db
    .prepare(`SELECT item_id, quantity FROM ${store.inventoryTable} WHERE student_id = ? ORDER BY item_id`)
    .all(studentId) as Array<{ item_id: string; quantity: number }>;
  return rows.map((r) => ({ itemId: r.item_id, quantity: Number(r.quantity) }));
}

function addItem(store: PetStore, studentId: string, itemId: string, delta: number): void {
  const now = Date.now();
  store.db
    .prepare(
      `INSERT INTO ${store.inventoryTable} (student_id, item_id, quantity, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(student_id, item_id) DO UPDATE SET
         quantity = MAX(0, quantity + excluded.quantity),
         updated_at = excluded.updated_at`,
    )
    .run(studentId, itemId, delta, now);
}

function writeState(store: PetStore, state: PetState): void {
  store.db
    .prepare(
      `UPDATE ${store.stateTable}
          SET name = ?, level = ?, hunger = ?, happiness = ?, xp = ?, updated_at = ?
        WHERE student_id = ?`,
    )
    .run(state.name, state.level, state.hunger, state.happiness, state.xp, Date.now(), state.studentId);
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** 注册/校正 3 个自有商品。使用 getById → create 的幂等路径，插件重启不会重复插入。 */
async function ensureCatalog(ctx: Ctx): Promise<void> {
  const catalog = ctx.services.rewardCatalog;
  const admin = ctx.services.rewardCatalogAdmin;
  if (!catalog || !admin) throw new Error('缺少 rewardCatalog / rewardCatalogAdmin 端口');

  for (const item of PET_ITEMS) {
    const existing = await Promise.resolve(catalog.getById(item.id));
    if (existing) continue;
    await Promise.resolve(
      admin.create({
        id: item.id,
        name: item.name,
        description: item.description,
        icon: item.icon,
        costPoints: item.costPoints,
        stock: null,
        type: 'virtual',
        fulfillmentKind: FULFILL_KIND,
        perUserLimit: (item as { perUserLimit?: number }).perUserLimit ?? null,
      }),
    );
  }
}

export default {
  manifest: {
    id: 'ext-pet',
    name: '电子宠物',
    version: '0.1.0',
    main: 'index.js',
  },

  activate: async (ctx: Ctx) => {
    const db = (await ctx.resolve(IDatabaseToken)) as DbLike;
    await ctx.db.ensureTable(
      'pet_state',
      'student_id TEXT PRIMARY KEY, name TEXT NOT NULL, level INTEGER NOT NULL DEFAULT 1, ' +
        'hunger INTEGER NOT NULL DEFAULT 50, happiness INTEGER NOT NULL DEFAULT 50, ' +
        'xp INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL',
    );
    await ctx.db.ensureTable(
      'pet_inventory',
      'student_id TEXT NOT NULL, item_id TEXT NOT NULL, quantity INTEGER NOT NULL DEFAULT 0, ' +
        'updated_at INTEGER NOT NULL, PRIMARY KEY (student_id, item_id)',
    );
    const store: PetStore = {
      db,
      stateTable: ctx.db.table('pet_state'),
      inventoryTable: ctx.db.table('pet_inventory'),
    };
    EXPORT_STORE = store;

    await ensureCatalog(ctx);

    // 履约器：兑换成功后由宿主异步调用；owner 由宿主注入，插件不可自报。
    const registry = ctx.services.rewardFulfillmentRegistry;
    if (!registry) throw new Error('缺少 rewardFulfillmentRegistry 端口');
    registry.register({
      kind: FULFILL_KIND,
      fulfill: async ({ rewardId, studentId }) => {
        const item = ITEM_BY_ID.get(rewardId);
        if (!item) return { ok: false, retryable: false, message: `未知宠物道具: ${rewardId}` };
        addItem(store, studentId, rewardId, 1);
        return { ok: true, ref: `pet:${rewardId}:${Date.now()}` };
      },
      refund: async ({ rewardId, studentId }) => {
        if (!ITEM_BY_ID.has(rewardId)) return;
        addItem(store, studentId, rewardId, -1);
      },
    });

    // ── 宠物状态 + 背包 ─────────────────────────────────────────────────
    ctx.http.get('/pet', async (req): Promise<PluginApiResponse> => {
      try {
        const studentId = req.actor?.userId;
        if (!studentId) throw new HttpError(401, '需要学生会话');
        const state = ensureState(store, studentId);
        return ok({ pet: state, inventory: listInventory(store, studentId), items: PET_ITEMS });
      } catch (err) {
        return fail(err);
      }
    });

    // ── 互动：feed / play / evolve（消耗背包）────────────────────────────
    ctx.http.post('/interact', async (req): Promise<PluginApiResponse> => {
      try {
        const studentId = req.actor?.userId;
        if (!studentId) throw new HttpError(401, '需要学生会话');
        const action = String(((req.body ?? {}) as Json).action ?? '');
        const itemId =
          action === 'feed' ? 'pet-food' : action === 'play' ? 'pet-toy' : action === 'evolve' ? 'pet-evolve' : '';
        if (!itemId) throw new HttpError(400, 'action 必须是 feed / play / evolve');

        const owned = listInventory(store, studentId).find((r) => r.itemId === itemId);
        if (!owned || owned.quantity <= 0) {
          throw new HttpError(409, '背包里没有这个道具，先去商城兑换', 'NO_ITEM');
        }

        const state = ensureState(store, studentId);
        addItem(store, studentId, itemId, -1);
        if (itemId === 'pet-food') {
          state.hunger = clamp(state.hunger + 20);
          state.happiness = clamp(state.happiness + 5);
          state.xp += 5;
        } else if (itemId === 'pet-toy') {
          state.happiness = clamp(state.happiness + 20);
          state.hunger = clamp(state.hunger - 5);
          state.xp += 5;
        } else {
          state.level += 1;
          state.xp += 10;
        }
        while (state.xp >= 100) {
          state.xp -= 100;
          state.level += 1;
        }
        writeState(store, state);
        return ok({ pet: state, inventory: listInventory(store, studentId) });
      } catch (err) {
        return fail(err);
      }
    });
  },

  deactivate: async () => {
    // 商品保留（卸载不删除，避免兑换记录孤儿化）；履约器由宿主按 owner 整批注销。
  },

  onStudentExport: (studentId: string) => {
    const store = EXPORT_STORE;
    if (!store) return { status: 'not_activated' };
    return {
      pet: readState(store, studentId),
      inventory: listInventory(store, studentId),
    };
  },

  onStudentDelete: (studentId: string) => {
    const store = EXPORT_STORE;
    if (!store) return;
    store.db.prepare(`DELETE FROM ${store.stateTable} WHERE student_id = ?`).run(studentId);
    store.db.prepare(`DELETE FROM ${store.inventoryTable} WHERE student_id = ?`).run(studentId);
  },
};
