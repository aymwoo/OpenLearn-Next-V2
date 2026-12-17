-- UP
-- 099_legacy_startup_schema_alignment.sql
-- 把 server/bootstrap-db.ts 的历史启动期 DDL 收进迁移链（P5-2）。
--
-- 背景：这些结构在 003（student_rollcalls / site_settings / agent_conversations）、
-- 016（学生点名与结课通票字段）、017（节奏信号 segment_id）、002（client_sessions
-- 过期列）里已有正式迁移，但启动路径一直用 CREATE TABLE IF NOT EXISTS / ALTER TABLE
-- 再做一遍兜底 —— schema 因此有两个入口，且启动路径的变更没有台账可追。
--
-- 本迁移把兜底动作登记为一次迁移：
--   * 现代库上每条 ALTER 都命中 duplicate column，executeSqlStatements 已容错跳过；
--   * 真正的价值在「台账说 016/017 已应用、结构却被部分恢复丢失」的历史库 —— 那些库
--     此前只能靠启动 DDL 自愈，现在由迁移链修复。
-- 幂等：重复执行不改变结构；P5-3 之后启动路径不再有这些 DDL。

CREATE TABLE IF NOT EXISTS student_rollcalls (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  class_id TEXT,
  lesson_id TEXT,
  picked_time INTEGER NOT NULL,
  rating TEXT,
  score INTEGER DEFAULT 0,
  reward_coins INTEGER DEFAULT 0,
  difficulty TEXT
);

ALTER TABLE student_rollcalls ADD COLUMN rating TEXT;
ALTER TABLE student_rollcalls ADD COLUMN score INTEGER DEFAULT 0;
ALTER TABLE student_rollcalls ADD COLUMN reward_coins INTEGER DEFAULT 0;
ALTER TABLE student_rollcalls ADD COLUMN difficulty TEXT;

ALTER TABLE classroom_exit_tickets ADD COLUMN core_answer TEXT;
ALTER TABLE classroom_exit_tickets ADD COLUMN is_correct INTEGER DEFAULT 0;
ALTER TABLE classroom_exit_tickets ADD COLUMN tier_level TEXT DEFAULT 'passed';
ALTER TABLE classroom_exit_tickets ADD COLUMN challenge_answer TEXT;

ALTER TABLE classroom_pacing_signals ADD COLUMN segment_id TEXT;

CREATE TABLE IF NOT EXISTS site_settings (
  id TEXT PRIMARY KEY,
  site_name TEXT,
  slogan TEXT,
  logo_url TEXT
);

CREATE TABLE IF NOT EXISTS agent_conversations (
  id TEXT PRIMARY KEY,
  conv_key TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_conv_key ON agent_conversations(conv_key, created_at);

ALTER TABLE client_sessions ADD COLUMN expires_at INTEGER;

-- DOWN
-- 结构对齐迁移刻意不提供回滚：这些列/表在 099 之前就由 003/016/017/002 建立，
-- 它们可能承载真实教学数据（点名评分、结课通票答案、会话归属），DROP COLUMN
-- 属于不可逆的数据破坏。需要回退时用迁移前的 pre_migration 快照恢复。
