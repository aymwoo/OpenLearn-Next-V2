/**
 * 闪点小游戏（Issue IL1B7P · M6）—— 积分商城的第二个可插拔内容。
 *
 * 目的：验证「换一个内容，同样零宿主改动」。它和 ext-pet 走完全相同的接缝：
 * 自有商品（fulfillmentKind = game-item）→ 履约器发券 → 私有表记成绩 → 学生数据导出/删除。
 *
 * 服务端只做三件事：发/扣游戏券、记录个人最佳、校验客户端上报的分数在合理区间
 * （小游戏判定在浏览器，服务端不做权威反作弊，只挡明显异常的数值）。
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

const FULFILL_KIND = 'game-item';
const TICKET_ID = 'game-ticket';
/** 10 秒内理论最高点击次数远小于此值；超出视为异常上报。 */
const MAX_SCORE = 300;

const GAME_ITEMS = [
  { id: TICKET_ID, name: '游戏券', description: '可玩一局「闪点」，10 秒内点中越多分越高', costPoints: 15, icon: '🎟️' },
] as const;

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
  return { status: 400, body: { success: false, error: err instanceof Error ? err.message : String(err) } };
}

interface GameStore {
  db: DbLike;
  profileTable: string;
  inventoryTable: string;
}

interface GameProfile {
  studentId: string;
  bestScore: number;
  plays: number;
  updatedAt: number;
}

let STORE: GameStore | null = null;

function readProfile(store: GameStore, studentId: string): GameProfile | null {
  const row = store.db
    .prepare(`SELECT student_id, best_score, plays, updated_at FROM ${store.profileTable} WHERE student_id = ?`)
    .get(studentId) as { student_id: string; best_score: number; plays: number; updated_at: number } | undefined;
  if (!row) return null;
  return {
    studentId: row.student_id,
    bestScore: Number(row.best_score),
    plays: Number(row.plays),
    updatedAt: Number(row.updated_at),
  };
}

function ensureProfile(store: GameStore, studentId: string): GameProfile {
  const existing = readProfile(store, studentId);
  if (existing) return existing;
  store.db
    .prepare(`INSERT INTO ${store.profileTable} (student_id, best_score, plays, updated_at) VALUES (?, 0, 0, ?)`)
    .run(studentId, Date.now());
  return readProfile(store, studentId)!;
}

function tickets(store: GameStore, studentId: string): number {
  const row = store.db
    .prepare(`SELECT quantity FROM ${store.inventoryTable} WHERE student_id = ? AND item_id = ?`)
    .get(studentId, TICKET_ID) as { quantity: number } | undefined;
  return Number(row?.quantity ?? 0);
}

function addTickets(store: GameStore, studentId: string, delta: number): void {
  store.db
    .prepare(
      `INSERT INTO ${store.inventoryTable} (student_id, item_id, quantity, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(student_id, item_id) DO UPDATE SET
         quantity = MAX(0, quantity + excluded.quantity),
         updated_at = excluded.updated_at`,
    )
    .run(studentId, TICKET_ID, delta, Date.now());
}

async function ensureCatalog(ctx: Ctx): Promise<void> {
  const catalog = ctx.services.rewardCatalog;
  const admin = ctx.services.rewardCatalogAdmin;
  if (!catalog || !admin) throw new Error('缺少 rewardCatalog / rewardCatalogAdmin 端口');
  for (const item of GAME_ITEMS) {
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
      }),
    );
  }
}

export default {
  manifest: {
    id: 'ext-mini-game',
    name: '闪点小游戏',
    version: '0.1.0',
    main: 'index.js',
  },

  activate: async (ctx: Ctx) => {
    const db = (await ctx.resolve(IDatabaseToken)) as DbLike;
    await ctx.db.ensureTable(
      'game_profile',
      'student_id TEXT PRIMARY KEY, best_score INTEGER NOT NULL DEFAULT 0, ' +
        'plays INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL',
    );
    await ctx.db.ensureTable(
      'game_inventory',
      'student_id TEXT NOT NULL, item_id TEXT NOT NULL, quantity INTEGER NOT NULL DEFAULT 0, ' +
        'updated_at INTEGER NOT NULL, PRIMARY KEY (student_id, item_id)',
    );
    const store: GameStore = {
      db,
      profileTable: ctx.db.table('game_profile'),
      inventoryTable: ctx.db.table('game_inventory'),
    };
    STORE = store;

    await ensureCatalog(ctx);

    const registry = ctx.services.rewardFulfillmentRegistry;
    if (!registry) throw new Error('缺少 rewardFulfillmentRegistry 端口');
    registry.register({
      kind: FULFILL_KIND,
      fulfill: async ({ rewardId, studentId }) => {
        if (rewardId !== TICKET_ID) return { ok: false, retryable: false, message: `未知游戏道具: ${rewardId}` };
        addTickets(store, studentId, 1);
        return { ok: true, ref: `game:ticket:${Date.now()}` };
      },
      refund: async ({ rewardId, studentId }) => {
        if (rewardId === TICKET_ID) addTickets(store, studentId, -1);
      },
    });

    // ── 我的成绩 + 票数 ─────────────────────────────────────────────────
    ctx.http.get('/game', async (req): Promise<PluginApiResponse> => {
      try {
        const studentId = req.actor?.userId;
        if (!studentId) throw new HttpError(401, '需要学生会话');
        return ok({
          profile: ensureProfile(store, studentId),
          tickets: tickets(store, studentId),
          item: GAME_ITEMS[0],
          maxScore: MAX_SCORE,
        });
      } catch (err) {
        return fail(err);
      }
    });

    // ── 结算一局：扣 1 张券，更新最佳成绩 ───────────────────────────────
    ctx.http.post('/play', async (req): Promise<PluginApiResponse> => {
      try {
        const studentId = req.actor?.userId;
        if (!studentId) throw new HttpError(401, '需要学生会话');
        const raw = ((req.body ?? {}) as Json).score;
        const score = Number(raw);
        if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE) {
          throw new HttpError(400, `score 必须是 0..${MAX_SCORE} 的整数`, 'INVALID_SCORE');
        }
        if (tickets(store, studentId) <= 0) {
          throw new HttpError(409, '没有游戏券了，先去商城兑换', 'NO_TICKET');
        }
        addTickets(store, studentId, -1);
        const profile = ensureProfile(store, studentId);
        const best = Math.max(profile.bestScore, score);
        store.db
          .prepare(
            `UPDATE ${store.profileTable} SET best_score = ?, plays = plays + 1, updated_at = ? WHERE student_id = ?`,
          )
          .run(best, Date.now(), studentId);
        return ok({
          profile: readProfile(store, studentId),
          tickets: tickets(store, studentId),
          newBest: best > profile.bestScore,
        });
      } catch (err) {
        return fail(err);
      }
    });
  },

  deactivate: async () => {
    // 商品保留；履约器由宿主按 owner 注销。
  },

  onStudentExport: (studentId: string) => {
    if (!STORE) return { status: 'not_activated' };
    return { profile: readProfile(STORE, studentId), tickets: tickets(STORE, studentId) };
  },

  onStudentDelete: (studentId: string) => {
    if (!STORE) return;
    STORE.db.prepare(`DELETE FROM ${STORE.profileTable} WHERE student_id = ?`).run(studentId);
    STORE.db.prepare(`DELETE FROM ${STORE.inventoryTable} WHERE student_id = ?`).run(studentId);
  },
};
