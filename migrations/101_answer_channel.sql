-- UP
-- 101_answer_channel.sql
-- 统一答题通道（Answer Channel）· 阶段 1：只建表，不接线。
--
-- 本迁移是纯加法：6 张 answer_* 表，不改任何既有表、不改任何既有通道的读写路径。
-- 事实源迁移策略见 docs 中的优化计划 §4/§9：
--   - authoritative 通道（投票 / 通票 / 白板随堂测 / 学案活动）最终把 sessions/responses 写到这里；
--   - projection 通道（测评 / 课件 / 作业）只登记 activity 绑定，作答数据仍读旧表。
-- 因此 answer_activities 对 (source_type, source_id) 唯一 —— 一个旧通道对象只允许一条绑定行，
-- 适配器用 INSERT ... ON CONFLICT DO NOTHING 幂等登记（见 server/services/answer/answer-service.ts）。
--
-- 兼容期不删旧表；本迁移的 DOWN 只删本迁移新建的表（空表，无数据风险）。

CREATE TABLE IF NOT EXISTS answer_activities (
  id TEXT PRIMARY KEY,                    -- aa_<uuid>
  source_type TEXT NOT NULL,              -- poll | buzzer | exit_ticket | whiteboard_quiz |
                                          -- assessment | xuean_activity | courseware | surface_assignment
  source_id TEXT NOT NULL,                -- 旧通道主键（pollId / assessmentAssignmentId / ...）
  adapter TEXT NOT NULL,                  -- poll | buzzer | exit_ticket | quiz | assessment | xuean | courseware | surface
  mode TEXT NOT NULL CHECK (mode IN ('authoritative','projection')),
  lesson_id TEXT,
  class_id TEXT,
  classroom_session_id TEXT,              -- 关联 classroom_sessions.id（课堂内活动）
  run_id TEXT,                            -- 关联 activity_runs.id（学案活动运行）
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('draft','open','closed','archived')),
  identity_mode TEXT NOT NULL DEFAULT 'named'
    CHECK (identity_mode IN ('named','anonymous')),
  grading_policy TEXT NOT NULL DEFAULT 'none'
    CHECK (grading_policy IN ('none','auto','manual')),
  submit_policy TEXT NOT NULL DEFAULT 'replace'
    CHECK (submit_policy IN ('replace','first_wins','single_winner')),
  reveal_policy_json TEXT NOT NULL DEFAULT '{}', -- 何时可见分数 / 解析
  config_json TEXT NOT NULL DEFAULT '{}',
  plugin_id TEXT,                         -- 插件注册的题型才有
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(source_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_answer_activities_lesson
  ON answer_activities(lesson_id, status);
CREATE INDEX IF NOT EXISTS idx_answer_activities_session
  ON answer_activities(classroom_session_id);

CREATE TABLE IF NOT EXISTS answer_items (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  item_key TEXT NOT NULL,                 -- 旧通道的稳定键：选项值 / elementId / itemId
  ordinal INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL,                     -- choice | text | scale | plugin:<pluginId>:<type>
  payload_json TEXT NOT NULL DEFAULT '{}',-- 题干 / 选项，学生可见
  answer_key_json TEXT,                   -- 仅服务端可读，永不下发给学生
  max_score REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(activity_id, item_key),
  FOREIGN KEY (activity_id) REFERENCES answer_activities(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS answer_sessions (
  id TEXT PRIMARY KEY,                    -- ans_<uuid>
  activity_id TEXT NOT NULL,
  student_id TEXT,                        -- 匿名为 NULL
  anon_key TEXT,                          -- 匿名声明的 HMAC，仅服务端比对，不导出
  attempt_no INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress','submitted','graded','released')),
  started_at INTEGER NOT NULL,
  deadline_at INTEGER,
  submitted_at INTEGER,
  score REAL,
  max_score REAL,
  needs_manual_review INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (activity_id) REFERENCES answer_activities(id) ON DELETE CASCADE
);

-- 同一活动下，同一身份（实名 / 匿名键）的同一次尝试只能有一条会话：重复开始用 upsert 续答。
CREATE UNIQUE INDEX IF NOT EXISTS idx_answer_sessions_identity
  ON answer_sessions(activity_id, COALESCE(student_id,''), COALESCE(anon_key,''), attempt_no);
CREATE INDEX IF NOT EXISTS idx_answer_sessions_student
  ON answer_sessions(student_id, activity_id);

CREATE TABLE IF NOT EXISTS answer_responses (
  session_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  response_json TEXT,
  score REAL,
  is_correct INTEGER,
  grader TEXT,                            -- auto | manual | plugin:<id>
  feedback TEXT,
  manual_override INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, item_key),
  FOREIGN KEY (session_id) REFERENCES answer_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS answer_events (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  session_id TEXT,
  seq INTEGER NOT NULL,
  event_type TEXT NOT NULL,               -- progress | submit | grade | override | curate | ...
  payload_json TEXT NOT NULL DEFAULT '{}',
  actor_id TEXT,
  actor_kind TEXT NOT NULL DEFAULT 'user' -- user | teacher | plugin | system
    CHECK (actor_kind IN ('user','teacher','plugin','system')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_answer_events_activity_seq
  ON answer_events(activity_id, seq);

CREATE TABLE IF NOT EXISTS answer_idempotency (
  session_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, client_request_id)
);

-- DOWN
DROP TABLE IF EXISTS answer_idempotency;
DROP INDEX IF EXISTS idx_answer_events_activity_seq;
DROP TABLE IF EXISTS answer_events;
DROP TABLE IF EXISTS answer_responses;
DROP INDEX IF EXISTS idx_answer_sessions_student;
DROP INDEX IF EXISTS idx_answer_sessions_identity;
DROP TABLE IF EXISTS answer_sessions;
DROP TABLE IF EXISTS answer_items;
DROP INDEX IF EXISTS idx_answer_activities_session;
DROP INDEX IF EXISTS idx_answer_activities_lesson;
DROP TABLE IF EXISTS answer_activities;
