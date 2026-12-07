/** @vitest-environment node */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import {
  getUserPluginScope,
  listUserPluginScopes,
  setUserPluginScope,
  isPluginEffective,
  clearUserPluginScopes,
  clearUserPluginScopesForUser,
} from '../user-scope.js';
import { loadMigrationsFromDirectory, runMigrations } from '../../db/migrator.js';

describe('插件个人启用偏好（Issue IL0WSX）', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db, loadMigrationsFromDirectory(path.resolve(process.cwd(), 'migrations')));
  });

  afterEach(() => db.close());

  it('迁移 094 建表与索引', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_user_scopes'")
      .all();
    expect(tables).toHaveLength(1);
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_plugin_user_scopes_user'")
      .all();
    expect(indexes).toHaveLength(1);
    const columns = db.prepare('PRAGMA table_info(plugin_user_scopes)').all() as Array<{ name: string }>;
    expect(columns.map((c) => c.name).sort()).toEqual(['enabled', 'plugin_id', 'updated_at', 'user_id']);
  });

  it('缺行 = 继承（undefined），写入后按用户隔离', () => {
    expect(getUserPluginScope(db, 'p1', 'u1')).toBeUndefined();
    setUserPluginScope(db, 'p1', 'u1', false, 1000);
    expect(getUserPluginScope(db, 'p1', 'u1')).toBe(false);
    expect(getUserPluginScope(db, 'p1', 'u2')).toBeUndefined();
    expect(getUserPluginScope(db, 'p2', 'u1')).toBeUndefined();

    const row = db
      .prepare('SELECT enabled, updated_at FROM plugin_user_scopes WHERE plugin_id = ? AND user_id = ?')
      .get('p1', 'u1') as {
      enabled: number;
      updated_at: number;
    };
    expect(row).toEqual({ enabled: 0, updated_at: 1000 });
  });

  it('同一 (plugin_id, user_id) 重复写入为 upsert', () => {
    setUserPluginScope(db, 'p1', 'u1', false, 1000);
    setUserPluginScope(db, 'p1', 'u1', true, 2000);
    expect(getUserPluginScope(db, 'p1', 'u1')).toBe(true);
    expect((db.prepare('SELECT COUNT(*) AS n FROM plugin_user_scopes').get() as { n: number }).n).toBe(1);
  });

  it('listUserPluginScopes 一次拿到该用户全部偏好，不含其他用户', () => {
    setUserPluginScope(db, 'p1', 'u1', false);
    setUserPluginScope(db, 'p2', 'u1', true);
    setUserPluginScope(db, 'p1', 'u2', true);
    expect([...listUserPluginScopes(db, 'u1').entries()].sort()).toEqual([
      ['p1', false],
      ['p2', true],
    ]);
  });

  it('isPluginEffective 真值表：全局非 active 恒 false，缺行随全局', () => {
    expect(isPluginEffective('active', undefined)).toBe(true);
    expect(isPluginEffective('active', true)).toBe(true);
    expect(isPluginEffective('active', false)).toBe(false);
    for (const status of ['disabled', 'inactive', 'installed', 'error', undefined, null]) {
      expect(isPluginEffective(status, undefined)).toBe(false);
      expect(isPluginEffective(status, true)).toBe(false);
    }
  });

  it('purge 按插件清理，账号删除按用户清理，互不影响', () => {
    setUserPluginScope(db, 'p1', 'u1', false);
    setUserPluginScope(db, 'p2', 'u1', false);
    setUserPluginScope(db, 'p1', 'u2', false);

    expect(clearUserPluginScopes(db, 'p1')).toBe(2);
    expect(getUserPluginScope(db, 'p1', 'u1')).toBeUndefined();
    expect(getUserPluginScope(db, 'p1', 'u2')).toBeUndefined();
    expect(getUserPluginScope(db, 'p2', 'u1')).toBe(false);

    expect(clearUserPluginScopesForUser(db, 'u1')).toBe(1);
    expect(getUserPluginScope(db, 'p2', 'u1')).toBeUndefined();
  });

  it('列表查询命中 idx_plugin_user_scopes_user', () => {
    setUserPluginScope(db, 'p1', 'u1', false);
    const plan = db
      .prepare('EXPLAIN QUERY PLAN SELECT plugin_id, enabled FROM plugin_user_scopes WHERE user_id = ?')
      .all('u1') as Array<{
      detail: string;
    }>;
    expect(plan.some((p) => p.detail.includes('idx_plugin_user_scopes_user'))).toBe(true);
  });
});
