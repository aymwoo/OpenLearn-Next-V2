-- UP
-- 102_answer_channel_flags.sql
-- 统一答题通道（Answer Channel）· 阶段 2：运行时开关列。
--
-- 只给 site_settings 加一列 answer_channel_json（单行 id='global'），存整份
-- `{ mode, read, events, plugins, sources }` 配置；NULL = 未配置 = 全关：
--   mode=off、read=legacy、events=legacy、plugins=false、
--   所有来源 write=legacy（不双写、不切读）。
--
-- 为什么是一个 JSON 列而不是逐列：
--   * 来源维度未来还会增加（学案/测评/课件/作业），逐列会不断迁移；
--   * 该配置只在启动/请求时读取，不参与索引与约束，JSON 足够；
--   * 结构校验在 server/services/runtime-policies.ts 的 normalize 里做（fail-closed），
--     不依赖 SQLite 的 CHECK（SQLite 的 json_valid 不能表达字段白名单）。
--
-- 与 101 一致的兼容策略：纯加法，不 drop 任何列；旧库上本 ALTER 只执行一次
-- （`_migrations` 台账保证），重复启动不会命中 duplicate column。
-- migrate 的 executeSqlStatements 对 duplicate column 已容错，因此此文件在
-- 「台账丢失但列已存在」的库上重放也不会中断启动。

ALTER TABLE site_settings ADD COLUMN answer_channel_json TEXT;

-- DOWN
ALTER TABLE site_settings DROP COLUMN answer_channel_json;
