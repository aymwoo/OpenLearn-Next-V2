-- UP
-- 096_reward_points_wallet.sql
-- 积分商城 M1（G9）：余额与兑换都按 (student_id, class_id, dimension_id)
-- 聚合 student_point_logs，此前 014 只有单列索引，聚合靠全表 SUM。
-- 商城上线后流水增长，补复合索引覆盖钱包聚合路径。

CREATE INDEX IF NOT EXISTS idx_student_point_logs_wallet
  ON student_point_logs(student_id, class_id, dimension_id);

-- DOWN
DROP INDEX IF EXISTS idx_student_point_logs_wallet;
