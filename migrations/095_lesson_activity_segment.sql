-- UP
-- 095_lesson_activity_segment.sql
-- Issue IL14JX：学案活动按教学环节归类。
--
-- lesson_activities 增加可空 segment_id，指向 lessons.timeline 里的环节 id。
-- 存量活动保持 NULL：前端按活动 type 规则推断归属，未命中的进「未归属」兜底，
-- 不回填、不丢失。环节 id 存于 JSON 串，沿用本库惯例不加外键，由业务层校验。

ALTER TABLE lesson_activities ADD COLUMN segment_id TEXT;

CREATE INDEX IF NOT EXISTS idx_lesson_activities_segment
  ON lesson_activities(lesson_id, segment_id);

-- DOWN
DROP INDEX IF EXISTS idx_lesson_activities_segment;
ALTER TABLE lesson_activities DROP COLUMN segment_id;
