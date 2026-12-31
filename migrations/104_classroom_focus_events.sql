-- UP
-- 104_classroom_focus_events.sql
-- Issue IL7FHS：课堂常态「学生端焦点离开浏览器」事件记录。
--
-- 背景：v0.7.0 的考试模式已把切屏 / 失焦 / 退出全屏记进 `assessment_attempts.proctor_json`，
-- 但那条链路只服务考试，且以计数（blurCount / switchTabCount）落在一个 JSON 列里，
-- 无法按课节 / 班级 / 学生做跨课节聚合，也没有「离开 — 返回」的时间区间语义。
--
-- 本表只解决一件事：记录**一次离开区间**（occurred_at → returned_at）。
--   * 只在课节处于 IN_CLASS_TEACHING（真实课堂会话）时写入，由服务层门禁；
--   * 不记录按键、鼠标轨迹、页面内容或任何可还原屏幕的信息，只留事件类型与时间；
--   * returned_at 为 NULL = 离开后尚未返回（报告里显示「未返回」，不臆造时长）；
--   * session_id 指向 classroom_sessions：同一课节的多场会话（重开）互不混淆。
--
-- 兼容性：纯新增表与索引，不改既有表、不写历史数据。

CREATE TABLE IF NOT EXISTS classroom_focus_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  class_id TEXT,
  student_id TEXT NOT NULL,
  student_name TEXT,
  -- blur | visibilitychange | pagehide
  event_type TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  -- NULL = 尚未返回
  returned_at INTEGER,
  duration_ms INTEGER,
  created_at INTEGER NOT NULL
);

-- 学生在该会话的「未返回」开区间查找（每次上报都要读）
CREATE INDEX IF NOT EXISTS idx_cfe_session_student
  ON classroom_focus_events(session_id, student_id, occurred_at);

-- 课节报告：按课节取全部事件
CREATE INDEX IF NOT EXISTS idx_cfe_lesson
  ON classroom_focus_events(lesson_id, occurred_at);

-- 学期聚合：按班级 / 学生跨课节汇总
CREATE INDEX IF NOT EXISTS idx_cfe_class
  ON classroom_focus_events(class_id, occurred_at);

CREATE INDEX IF NOT EXISTS idx_cfe_student
  ON classroom_focus_events(student_id, occurred_at);

-- DOWN
DROP INDEX IF EXISTS idx_cfe_student;
DROP INDEX IF EXISTS idx_cfe_class;
DROP INDEX IF EXISTS idx_cfe_lesson;
DROP INDEX IF EXISTS idx_cfe_session_student;
DROP TABLE IF EXISTS classroom_focus_events;
