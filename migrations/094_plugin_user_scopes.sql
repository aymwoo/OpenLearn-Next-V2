-- UP
-- 094_plugin_user_scopes.sql
-- Issue IL0WSX / F-0028：教师级插件个人启用偏好（方案 A）。
--
-- 语义：缺行 = 继承全局；effective = 全局 active AND 个人未停用。
-- 这是「用户偏好投影」，不是租户列：不增加插件实例、不触发生命周期、
-- 不绕过 capabilities / network grants / public routes 审批（见 ADR-001）。
--
-- 不加外键（与既有表惯例一致）；plugin_id 用 plugins.id（DB UUID），
-- 与 plugin_config / plugin_*_grants 的键口径一致。

CREATE TABLE IF NOT EXISTS plugin_user_scopes (
  plugin_id  TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (plugin_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_plugin_user_scopes_user
  ON plugin_user_scopes (user_id);

-- DOWN
DROP INDEX IF EXISTS idx_plugin_user_scopes_user;
DROP TABLE IF EXISTS plugin_user_scopes;
