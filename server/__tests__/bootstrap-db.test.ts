import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runStartupMigrations } from '../bootstrap-db.js';

/**
 * Characterization test for the startup DB maintenance extracted from server.ts.
 *
 * P5-3 起启动路径**只允许 DML**：建表/加列已全部收进 `migrations/099`，
 * 旧默认插件的升级删除已收进 `migrations/100`。因此这里除了钉住剩余的
 * 会话清理与课件自愈行为，还显式断言「启动路径没有任何 DDL」—— 结构性
 * 回归不应只靠 `scripts/check-startup-ddl.mjs` 的静态扫描兜底。
 *
 * The mock `prepare` returns a fresh statement per call; we record every
 * statement (with its SQL) so assertions can find `run` calls for a given SQL
 * key regardless of how many times `db.prepare(...)` was invoked.
 */
describe('runStartupMigrations', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  function buildMocks() {
    const executed: string[] = [];
    const prepared: { sql: string; get: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn> }[] = [];
    const seededChanges = new Map<string, number>();
    const throwOnExec = new Set<string>();

    const db = {
      exec: (sql: string) => {
        if (throwOnExec.has(sql)) throw new Error('simulated: table missing');
        executed.push(sql);
      },
      prepare: (sql: string) => {
        const get = vi.fn(() => undefined);
        const run = vi.fn(() => ({ changes: seededChanges.get(sql) ?? 0 }));
        prepared.push({ sql, get, run });
        return { get, run };
      },
    };

    const runCallsFor = (sql: string) => prepared.filter((p) => p.sql === sql).flatMap((p) => p.run.mock.calls);

    return { db, executed, prepared, seededChanges, throwOnExec, runCallsFor };
  }

  it('启动路径不再执行任何 DDL（建表/加列全部由 migrations 承担）', async () => {
    const m = buildMocks();
    await runStartupMigrations(m.db);
    const ddl = m.executed.filter((sql) => /\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|TRIGGER)\b/i.test(sql));
    expect(ddl).toEqual([]);
  });

  it('counts cleaned-up sessions and logs the total', async () => {
    const m = buildMocks();
    m.seededChanges.set('DELETE FROM client_sessions WHERE expires_at IS NOT NULL AND expires_at < ?', 2);
    m.seededChanges.set('DELETE FROM client_sessions WHERE updated_at IS NOT NULL AND (? - updated_at) > ?', 1);
    await runStartupMigrations(m.db);

    expect(m.runCallsFor('DELETE FROM client_sessions WHERE expires_at IS NOT NULL AND expires_at < ?')).toHaveLength(
      1,
    );
    expect(
      m.runCallsFor('DELETE FROM client_sessions WHERE updated_at IS NOT NULL AND (? - updated_at) > ?'),
    ).toHaveLength(1);
    const logged = logSpy.mock.calls.some(
      (c: unknown[]) => typeof c[0] === 'string' && (c[0] as string).includes('Cleaned up 3 expired sessions'),
    );
    expect(logged).toBe(true);
  });

  it('自愈课件入口：同步 system_resources 并纠正误写的 index.html', async () => {
    const m = buildMocks();
    await runStartupMigrations(m.db);
    expect(m.executed.some((sql) => sql.includes('INSERT OR IGNORE INTO courseware'))).toBe(true);
    expect(m.executed.some((sql) => sql.includes('UPDATE courseware'))).toBe(true);
  });

  it('会话清理失败只告警，不阻断启动', async () => {
    const m = buildMocks();
    m.seededChanges.set('DELETE FROM client_sessions WHERE expires_at IS NOT NULL AND expires_at < ?', 0);
    const db = {
      ...m.db,
      prepare: (sql: string) => {
        if (sql.includes('DELETE FROM client_sessions')) throw new Error('simulated: no such table');
        return m.db.prepare(sql);
      },
    };
    await expect(runStartupMigrations(db)).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('resolves without throwing on a clean run', async () => {
    const m = buildMocks();
    await expect(runStartupMigrations(m.db)).resolves.toBeUndefined();
  });
});
