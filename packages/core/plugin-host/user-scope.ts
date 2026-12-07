/**
 * 插件个人启用偏好（Issue IL0WSX / F-0028，方案 A）。
 *
 * 这是「用户 × 插件」的**投影视图**，不是第二套插件实例：
 * - 缺行 = 继承全局，升级后零行为变化；
 * - effective = 全局 active AND 个人未停用；
 * - 个人开关不触发生命周期、不新增 worker、不绕过任何能力/网络/公开路由审批。
 *
 * 数据表由迁移 094 建立（`plugin_user_scopes`）。所有查询都命中
 * `PRIMARY KEY (plugin_id, user_id)` 或 `idx_plugin_user_scopes_user`，
 * 避免 `GET /api/plugins` 轮询时全表扫。
 */

/**
 * 只依赖 `prepare().get/all/run`，因此既能接真正的 better-sqlite3 Database，
 * 也能接内核 DI 的 `SqliteDatabase`（builtin 插件通过 token 拿到的那个）。
 */
export interface PluginScopeDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

/** `undefined` = 没有偏好行（继承全局）。 */
export type UserPluginScope = boolean | undefined;

export function getUserPluginScope(db: PluginScopeDb, pluginId: string, userId: string): UserPluginScope {
  const row = db
    .prepare('SELECT enabled FROM plugin_user_scopes WHERE plugin_id = ? AND user_id = ?')
    .get(pluginId, userId) as { enabled: number } | undefined;
  return row === undefined ? undefined : Number(row.enabled) === 1;
}

/** 一次查询取出某用户全部偏好，供列表端点批量投影。 */
export function listUserPluginScopes(db: PluginScopeDb, userId: string): Map<string, boolean> {
  const rows = db.prepare('SELECT plugin_id, enabled FROM plugin_user_scopes WHERE user_id = ?').all(userId) as Array<{
    plugin_id: string;
    enabled: number;
  }>;
  return new Map(rows.map((row) => [row.plugin_id, Number(row.enabled) === 1]));
}

export function setUserPluginScope(
  db: PluginScopeDb,
  pluginId: string,
  userId: string,
  enabled: boolean,
  now: number = Date.now(),
): void {
  db.prepare(
    `INSERT INTO plugin_user_scopes (plugin_id, user_id, enabled, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(plugin_id, user_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(pluginId, userId, enabled ? 1 : 0, now);
}

/**
 * 计算最终可见性。全局非 active 恒为 false —— 个人开关永远不能越过管理员。
 */
export function isPluginEffective(globalStatus: string | undefined | null, userScope: UserPluginScope): boolean {
  if (globalStatus !== 'active') return false;
  return userScope !== false;
}

/** purge 卸载时按插件清理；返回删除行数。 */
export function clearUserPluginScopes(db: PluginScopeDb, pluginId: string): number {
  const result = db.prepare('DELETE FROM plugin_user_scopes WHERE plugin_id = ?').run(pluginId) as { changes: number };
  return result.changes;
}

/** 账号物理删除时按用户清理；返回删除行数。 */
export function clearUserPluginScopesForUser(db: PluginScopeDb, userId: string): number {
  const result = db.prepare('DELETE FROM plugin_user_scopes WHERE user_id = ?').run(userId) as { changes: number };
  return result.changes;
}
