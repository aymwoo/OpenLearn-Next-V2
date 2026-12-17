-- UP
-- 100_legacy_default_plugin_upgrade.sql
-- 旧默认插件升级 DML 收口（P5-4）。
--
-- 背景：这两条 DELETE 原先写在 server/bootstrap-db.ts 的启动路径里，每次启动都跑一遍
-- 「按插件名查 manifest / 源码，缺新字段就删库行让内置插件重装」。它有三个问题：
--   * 每次启动都查一遍 plugins 表，日志无法区分「这次真的升级了」和「只是检查」；
--   * 逻辑在迁移链之外，`_migrations` 台账看不到，排障时要读源码才知道数据被删过；
--   * 与内置插件版本脱钩 —— 判断依据是 manifest 里有没有某个字符串。
--
-- 处理：搬成一次性迁移。台账保证只执行一次；真要重跑需显式删掉 _migrations 里
-- 本条目，不存在「重启后又删一次」的路径。
-- 判据与原启动逻辑逐字一致：缺 `classroomTools` / 缺 `actorId:` 的旧行删除，
-- 由内置插件初始化重新安装当前版本。

DELETE FROM plugins
 WHERE name = 'Quiz Component Plugin'
   AND (
     manifest IS NULL
     OR manifest NOT LIKE '%classroomTools%'
     OR source_code IS NULL
     OR source_code NOT LIKE '%actorId:%'
   );

DELETE FROM plugins
 WHERE name = 'Random Student Picker (随机点名小工具)'
   AND (manifest IS NULL OR manifest NOT LIKE '%classroomTools%');

-- DOWN
-- 数据迁移刻意不提供回滚：被删除的是「缺新字段的旧插件行」，原行内容无法还原，
-- 回滚只会留下空表。需要回退时用迁移前的 pre_migration 快照恢复。
