// server/bootstrap-db.ts
//
// 启动期数据维护。**这里不允许出现任何 DDL**（CREATE TABLE / ALTER TABLE 等）：
// P5 起 schema 变更只有 `migrations/` 一个入口，历史遗留的启动建表/加列已收进
// `migrations/099_legacy_startup_schema_alignment.sql`，并由
// `scripts/check-startup-ddl.mjs` 在 CI 里守住（新增 DDL 直接失败）。
//
// 剩余的职责全部是**数据**维护，且都是幂等 DML：
//   1. 旧默认插件的升级删除（P5-4 起搬进 `migrations/100_legacy_default_plugin_upgrade.sql`，
//      这里只保留注释说明去向）；
//   2. SEC-AUTH-03 过期/闲置会话清理；
//   3. 课件入口自愈（system_resources → courseware）。
//
// Characterization test: server/__tests__/bootstrap-db.test.ts

export interface MigrationDb {
  exec(sql: string): void;
  prepare(sql: string): {
    get: (...params: unknown[]) => unknown;
    run: (...params: unknown[]) => { changes?: number };
  };
}

export async function runStartupMigrations(db: MigrationDb): Promise<void> {
  // SEC-AUTH-03: 启动时清理过期 session
  try {
    const now = Date.now();
    const idleTimeout = 24 * 60 * 60 * 1000;
    const deletedExpired = db
      .prepare('DELETE FROM client_sessions WHERE expires_at IS NOT NULL AND expires_at < ?')
      .run(now);
    const deletedIdle = db
      .prepare('DELETE FROM client_sessions WHERE updated_at IS NOT NULL AND (? - updated_at) > ?')
      .run(now, idleTimeout);
    const totalDeleted = (deletedExpired.changes || 0) + (deletedIdle.changes || 0);
    if (totalDeleted > 0) {
      console.log(`[Session] Cleaned up ${totalDeleted} expired sessions on startup.`);
    }
  } catch (e) {
    console.warn('[Session] Could not clean up expired sessions:', e);
  }

  // Self-heal: 自动同步 system_resources 到 courseware，并纠正历史记录中误将任意名 HTML 硬编码为 index.html 的问题
  try {
    db.exec(`
      INSERT OR IGNORE INTO courseware (id, uuid, name, type, entry, created_at)
      SELECT id, id, name, type,
        CASE
          WHEN name LIKE '%.html' OR name LIKE '%.htm' THEN name
          ELSE 'index.html'
        END,
        created_at
      FROM system_resources;
    `);

    db.exec(`
      UPDATE courseware
      SET entry = name
      WHERE (entry = 'index.html' OR entry IS NULL OR entry = '')
        AND (name LIKE '%.html' OR name LIKE '%.htm');
    `);
    console.log('[Courseware] Courseware entries and system_resources synced successfully.');
  } catch (e) {
    console.warn('[Courseware] Could not self-heal courseware entries:', e);
  }
}
