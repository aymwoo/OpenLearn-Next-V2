import { describe, it, expect, beforeEach } from 'vitest';
import betterSqlite3 from 'better-sqlite3';
import { RewardCatalogService } from '../reward-catalog-service.js';
import { RewardCatalogAdminService } from '../reward-catalog-admin-service.js';

describe('RewardCatalogAdminService — owner 注入与自有商品隔离（B3 / G6）', () => {
  let db: betterSqlite3.Database;
  let admin: RewardCatalogAdminService;

  beforeEach(() => {
    db = betterSqlite3(':memory:');
    db.exec(`
      CREATE TABLE reward_catalog (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_en TEXT,
        description TEXT,
        icon TEXT,
        color TEXT,
        cost_points REAL NOT NULL,
        stock INTEGER,
        redeemed_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        eligibility_json TEXT,
        available_from INTEGER,
        available_until INTEGER,
        sort_order INTEGER NOT NULL DEFAULT 100,
        type TEXT NOT NULL DEFAULT 'generic',
        fulfillment_kind TEXT NOT NULL DEFAULT 'none',
        source_plugin_id TEXT,
        per_user_limit INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    admin = new RewardCatalogAdminService(new RewardCatalogService(db));
  });

  it('宿主创建：source_plugin_id 为 NULL；插件创建：强制注入为插件 id', () => {
    const hostItem = admin.create({ id: 'host-1', name: '宿主商品', costPoints: 10 }, null) as {
      sourcePluginId: string | null;
    };
    expect(hostItem.sourcePluginId).toBeNull();

    const pluginItem = admin.create({ id: 'pet-1', name: '宠物粮', costPoints: 5 }, 'ext-pet') as {
      sourcePluginId: string | null;
    };
    expect(pluginItem.sourcePluginId).toBe('ext-pet');
  });

  it('创建持久化 type / fulfillmentKind / perUserLimit', () => {
    const item = admin.create(
      { id: 'r-1', name: '进化解锁', costPoints: 50, type: 'virtual', fulfillmentKind: 'pet-evolve', perUserLimit: 1 },
      'ext-pet',
    ) as { type: string; fulfillmentKind: string; perUserLimit: number | null };
    expect(item.type).toBe('virtual');
    expect(item.fulfillmentKind).toBe('pet-evolve');
    expect(item.perUserLimit).toBe(1);
  });

  it('插件只能改自己的商品，改他人商品抛错；宿主可改全部', () => {
    admin.create({ id: 'a-1', name: 'A 商品', costPoints: 10 }, 'ext-a');
    admin.create({ id: 'b-1', name: 'B 商品', costPoints: 10 }, 'ext-b');

    expect(() => admin.update('b-1', { name: '被 A 改' }, 'ext-a')).toThrow(/无权修改/);
    const own = admin.update('a-1', { name: 'A 改名' }, 'ext-a') as { name: string };
    expect(own.name).toBe('A 改名');

    const hostChanged = admin.update('b-1', { name: '宿主改名' }, null) as { name: string };
    expect(hostChanged.name).toBe('宿主改名');
  });

  it('update 不能改归属（忽略 patch.sourcePluginId），且只改提供的字段', () => {
    admin.create({ id: 'x-1', name: 'X', costPoints: 10, type: 'generic' }, 'ext-x');
    const updated = admin.update('x-1', { costPoints: 20, icon: 'star', sourcePluginId: 'ext-evil' }, 'ext-x') as {
      costPoints: number;
      icon: string | null;
      sourcePluginId: string | null;
      name: string;
    };
    expect(updated.costPoints).toBe(20);
    expect(updated.icon).toBe('star');
    // 归属不可被 patch 篡改（owner 注入优先）
    expect(updated.sourcePluginId).toBe('ext-x');
    // 未提供的字段保持不变
    expect(updated.name).toBe('X');
  });

  it('setStatus 同样受 owner 隔离', () => {
    admin.create({ id: 's-1', name: 'S', costPoints: 10 }, 'ext-s');
    expect(() => admin.setStatus('s-1', 'inactive', 'ext-other')).toThrow(/无权操作/);
    expect(admin.setStatus('s-1', 'inactive', 'ext-s')).toBe(true);
  });

  it('update 不存在返回 null', () => {
    expect(admin.update('ghost', { name: 'x' }, null)).toBeNull();
  });
});
