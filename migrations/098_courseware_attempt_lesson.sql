-- UP
-- 098_courseware_attempt_lesson.sql
-- 给旧链路 courseware_attempt 补「课节归属」（Issue IL1BKS）。
--
-- 背景：courseware_attempt 自 000 起只有 (courseware_id, student_id, started_at, status)，
-- 回答不了「这次提交属于哪一节课」。统一成绩视图要按课节过滤时，只能靠迁移 085 的
-- Surface 关联间接推断；旧课件（未走 LearningSurface 的 html-applet / 导入课包）完全
-- 没有关联，教师端按课节查询就看不到任何提交。
--
-- 处理：
--   1. 新增 lesson_id：新作答在 /api/courseware/:id/access-token 时按注入令牌里已有的
--      lessonId 直接写入（attempt 创建处），不再依赖任何推断；
--   2. 存量先用 085 的显式关联回填（deterministic，跑在迁移里）；
--   3. 仍无法归属的保持 NULL —— 视图对学生自读放宽、对教师端排除，无法归属的旧数据
--      不会冒充当前课节；需要更完整的历史归属时跑
--      `node scripts/backfill-courseware-attempt-lesson.mjs --apply`（按课堂会话时间窗
--      推断，默认 dry-run）。

ALTER TABLE courseware_attempt ADD COLUMN lesson_id TEXT;

CREATE INDEX IF NOT EXISTS idx_courseware_attempt_lesson
  ON courseware_attempt(lesson_id);

UPDATE courseware_attempt
   SET lesson_id = (
         SELECT sa.lesson_id
           FROM learning_surface_attempts sa
          WHERE sa.courseware_attempt_id = courseware_attempt.id
            AND sa.is_preview = 0
          ORDER BY sa.updated_at DESC
          LIMIT 1
       )
 WHERE lesson_id IS NULL
   AND EXISTS (
         SELECT 1
           FROM learning_surface_attempts sa
          WHERE sa.courseware_attempt_id = courseware_attempt.id
            AND sa.is_preview = 0
       );

-- DOWN
DROP INDEX IF EXISTS idx_courseware_attempt_lesson;
ALTER TABLE courseware_attempt DROP COLUMN lesson_id;
