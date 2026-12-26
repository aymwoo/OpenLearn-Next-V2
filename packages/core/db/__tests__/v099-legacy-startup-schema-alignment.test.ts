/**
 * 迁移 099（历史启动期 DDL 对齐）的升级演练。
 *
 * 099 承接的建表/加列在 003/016/017/002 里已经有了正式迁移，所以它的价值不是
 * 「新结构」，而是两件事：
 *   1. 在 `_migrations` 里留一条可追踪的回执 —— 启动路径从此不必再自愈；
 *   2. 对「台账说已应用、结构却被部分恢复丢失」的库可重复执行且不报错
 *      （依赖 `executeSqlStatements` 的 duplicate column 容错）。
 *
 * 因此断言分三步：098 旧库升级后与金样一致 → 空库全量迁移与金样一致 →
 * 迁移体重复执行不抛错。
 */
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { executeSqlStatements, loadMigrationsFromDirectory, runMigrations } from '../migrator.js';
import { extractSchemaSnapshot, loadSchemaGolden } from '../schema-golden.js';

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const TARGET = '099_legacy_startup_schema_alignment';

function migrationNumber(name: string): number {
  const match = /^(\d+)_/.exec(name);
  if (!match) throw new Error(`unexpected migration name ${name}`);
  return Number.parseInt(match[1], 10);
}

describe('迁移 099：098 升级与空库全量迁移结构一致，且可重复执行', () => {
  const dbs: Database.Database[] = [];

  afterEach(() => {
    while (dbs.length > 0) dbs.pop()?.close();
  });

  it('098 旧库升到 099 后与金样一致，迁移体可再执行一次', () => {
    const all = loadMigrationsFromDirectory(migrationsDir);
    const golden = loadSchemaGolden(migrationsDir);
    const migration = all.find((item) => item.name === TARGET);
    expect(migration, '迁移文件 099 必须存在').toBeDefined();

    const legacy = all.filter((item) => migrationNumber(item.name) <= 98);
    const db = new Database(':memory:');
    dbs.push(db);
    runMigrations(db, legacy);
    // 金样随迁移演进（101 起新增 answer_* 表）：098 旧库只需与「当时已存在」的表结构一致，
    // 后续新增表由 line 48 之后的全量迁移覆盖，不能反过来要求旧库预先具备。
    const legacySnapshot = extractSchemaSnapshot(db);
    for (const [table, columns] of Object.entries(legacySnapshot)) {
      // 后续迁移还会给旧表加列（如 102 的 site_settings.answer_channel_json），
      // 因此旧库只要求「当时已有的列」被金样包含，而不是与金样逐列相等。
      expect(golden.tables[table]).toEqual(expect.arrayContaining(columns));
    }
    expect(legacySnapshot).not.toHaveProperty('answer_activities');

    // 098 → 099：结构不变（这些列在 003/016/017 已建立），但台账补上条目
    runMigrations(db, all);
    expect(
      (db.prepare('SELECT name FROM _migrations WHERE name = ?').get(TARGET) as { name: string } | undefined)?.name,
    ).toBe(TARGET);
    expect(extractSchemaSnapshot(db)).toEqual(golden.tables);

    // 幂等：重复执行迁移体不抛错（duplicate column 被 executeSqlStatements 吸收）
    expect(() => executeSqlStatements(db, migration!.up)).not.toThrow();
    expect(extractSchemaSnapshot(db)).toEqual(golden.tables);
  });

  it('空库全量迁移与金样完全一致', () => {
    const db = new Database(':memory:');
    dbs.push(db);
    runMigrations(db, loadMigrationsFromDirectory(migrationsDir));
    expect(extractSchemaSnapshot(db)).toEqual(loadSchemaGolden(migrationsDir).tables);
  });
});
