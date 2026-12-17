/**
 * 迁移 100（旧默认插件升级 DML 收口）的升级演练。
 *
 * 这两条 DELETE 原本每次启动都跑（`server/bootstrap-db.ts`）。搬进迁移后要保证：
 *   1. 判据没变 —— 只删「manifest 缺 classroomTools / 源码缺 actorId:」的旧行；
 *   2. 只跑一次 —— 台账记录后重复启动不再删除（用户重装的插件不会被再删掉）；
 *   3. 不误伤 —— 名字相近但不是内置旧插件的行必须保留。
 */
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { loadMigrationsFromDirectory, runMigrations } from '../migrator.js';

const migrationsDir = path.resolve(process.cwd(), 'migrations');
const TARGET = '100_legacy_default_plugin_upgrade';

function migrationNumber(name: string): number {
  const match = /^(\d+)_/.exec(name);
  if (!match) throw new Error(`unexpected migration name ${name}`);
  return Number.parseInt(match[1], 10);
}

function insertPlugin(db: Database.Database, id: string, name: string, manifest: string, sourceCode: string): void {
  db.prepare('INSERT INTO plugins (id, name, manifest, source_code, status, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    name,
    manifest,
    sourceCode,
    'installed',
    1,
  );
}

function pluginIds(db: Database.Database): string[] {
  return (db.prepare('SELECT id FROM plugins ORDER BY id').all() as { id: string }[]).map((row) => row.id);
}

describe('迁移 100：旧默认插件升级只删过期行，且只执行一次', () => {
  const dbs: Database.Database[] = [];

  afterEach(() => {
    while (dbs.length > 0) dbs.pop()?.close();
  });

  it('升级演练：过期行被删、新行与无关行保留；重跑迁移不再删除', () => {
    const all = loadMigrationsFromDirectory(migrationsDir);
    const legacy = all.filter((migration) => migrationNumber(migration.name) < 100);
    const db = new Database(':memory:');
    dbs.push(db);
    runMigrations(db, legacy);

    insertPlugin(db, 'quiz-outdated', 'Quiz Component Plugin', '{}', 'x');
    insertPlugin(db, 'quiz-current', 'Quiz Component Plugin', '{"classroomTools":1}', 'actorId:1');
    insertPlugin(db, 'quiz-no-actor', 'Quiz Component Plugin', '{"classroomTools":1}', 'export default {}');
    insertPlugin(db, 'picker-outdated', 'Random Student Picker (随机点名小工具)', '{}', '');
    insertPlugin(db, 'picker-current', 'Random Student Picker (随机点名小工具)', '{"classroomTools":1}', '');
    insertPlugin(db, 'unrelated', 'Random Student Picker Plus', '{}', '');

    expect(runMigrations(db, all)).toEqual([]);
    expect(
      (db.prepare('SELECT name FROM _migrations WHERE name = ?').get(TARGET) as { name: string } | undefined)?.name,
    ).toBe(TARGET);

    expect(pluginIds(db)).toEqual(['picker-current', 'quiz-current', 'unrelated']);

    // 二次启动：台账已记录，迁移不会再跑；即便用户手工装回旧行也不会被再次删除
    insertPlugin(db, 'quiz-reinstalled', 'Quiz Component Plugin', '{}', 'x');
    runMigrations(db, all);
    expect(pluginIds(db)).toEqual(['picker-current', 'quiz-current', 'quiz-reinstalled', 'unrelated']);
  });
});
