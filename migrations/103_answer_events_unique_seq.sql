-- UP
-- 103_answer_events_unique_seq.sql
-- 统一答题通道（Answer Channel）· 阶段 3：事件序号唯一约束。
--
-- 阶段 1 只给 `answer_events(activity_id, seq)` 建了普通索引，`appendAnswerEvent`
-- 采用「先 MAX(seq)+1 再 INSERT」的单写者假设。阶段 3 起事件由旧通道、镜像补偿
-- 与插件共同写入，必须由数据库保证同一活动内序号不重复：
--   * 并发写者拿到同一个 seq 时，后到者命中 UNIQUE 约束失败；
--   * 服务层捕获该冲突并重试（见 answer-service.ts 的 appendAnswerEvent）。
--
-- 建唯一索引前先做一次幂等去重：历史库若因早期单写者假设留下了重复 seq，
-- 直接建索引会失败。保留 `created_at` 最早、`id` 最小的那条（同批写入的稳定顺序），
-- 其余删除。重复行本身是缺陷数据，事件载荷不含答案，删除不影响任何读到它的路径。
--
-- 兼容性：只替换索引（同名先 DROP 再建 UNIQUE），不改表结构、不改列。

DELETE FROM answer_events
 WHERE id IN (
   SELECT id
     FROM (
       SELECT id,
              ROW_NUMBER() OVER (PARTITION BY activity_id, seq ORDER BY created_at ASC, id ASC) AS rn
         FROM answer_events
     )
    WHERE rn > 1
 );

DROP INDEX IF EXISTS idx_answer_events_activity_seq;

CREATE UNIQUE INDEX IF NOT EXISTS idx_answer_events_activity_seq
  ON answer_events(activity_id, seq);

-- DOWN
DROP INDEX IF EXISTS idx_answer_events_activity_seq;

CREATE INDEX IF NOT EXISTS idx_answer_events_activity_seq
  ON answer_events(activity_id, seq);
