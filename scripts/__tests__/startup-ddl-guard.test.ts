/**
 * 启动期 DDL 守卫自检（P5-1）。
 *
 * 守卫本身只做静态指纹比对，但它守的是一条**结构性约定**：启动路径不得改 schema。
 * 所以这里既断言真实文件的当前状态（`bootstrap-db.ts` 零 DDL、白名单为空），
 * 也断言「新增 DDL 一定会被抓到」—— 否则守卫可能因为正则失效而永远绿灯。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STARTUP_DDL_BASELINE, diffStartupDdl, extractStartupDdl } from '../check-startup-ddl.mjs';

const ROOT = process.cwd();
const BOOTSTRAP_FILE = path.join(ROOT, 'server/bootstrap-db.ts');

describe('check-startup-ddl', () => {
  it('bootstrap-db.ts 当前没有任何 DDL，且白名单为空', () => {
    const found = extractStartupDdl(readFileSync(BOOTSTRAP_FILE, 'utf8'));
    expect(found).toEqual([]);
    expect(STARTUP_DDL_BASELINE).toEqual([]);
  });

  it('新增 CREATE TABLE / ALTER TABLE 会被识别为白名单外条目', () => {
    const found = extractStartupDdl(`
      db.exec(\`CREATE TABLE IF NOT EXISTS extra_table (id TEXT)\`);
      db.exec('ALTER TABLE plugins ADD COLUMN extra_col TEXT');
    `);
    const diff = diffStartupDdl(found, STARTUP_DDL_BASELINE);
    expect(diff.added).toEqual(['ALTER TABLE plugins ADD COLUMN extra_col', 'CREATE TABLE extra_table']);
    expect(diff.stale).toEqual([]);
  });

  it('DML 与注释里的 DDL 不误报', () => {
    const found = extractStartupDdl(`
      // 注意：不要在这里写 CREATE TABLE foo (id TEXT) —— 结构变更走 migrations/
      /* ALTER TABLE bar ADD COLUMN legacy TEXT 只是注释 */
      db.exec('DELETE FROM client_sessions WHERE expires_at < ?');
      db.prepare('INSERT OR IGNORE INTO courseware (id) SELECT id FROM system_resources');
    `);
    expect(found).toEqual([]);
  });

  it('白名单里已消失的条目会被判为过期（要求同步收缩）', () => {
    const found = extractStartupDdl('db.exec("SELECT 1")');
    const diff = diffStartupDdl(found, ['CREATE TABLE legacy_table']);
    expect(diff.added).toEqual([]);
    expect(diff.stale).toEqual(['CREATE TABLE legacy_table']);
  });

  it('格式差异不影响指纹（缩进/换行/IF NOT EXISTS）', () => {
    const a = extractStartupDdl('db.exec(`CREATE TABLE student_rollcalls (id TEXT)`)');
    const b = extractStartupDdl('db.exec(`\n  CREATE   TABLE\n  IF NOT EXISTS student_rollcalls (\n id TEXT\n )`)');
    expect(a).toEqual(['CREATE TABLE student_rollcalls']);
    expect(b).toEqual(a);
  });
});
