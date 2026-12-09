-- UP
-- 097_reward_fulfillment.sql
-- 积分商城 M2（G1–G3）：奖励目录扩列 + 履约表。
--
-- 兑换事务保持不变（资金事实仍写 reward_redemptions.status='completed'）；
-- 交付状态单独由 reward_fulfillments 承载，避免「兑换是否成功」依赖异步履约。
-- 履约必须在兑换事务之外执行（履约器是插件 RPC，异步，塞不进 better-sqlite3 同步事务），
-- 语义是「钱先原子扣完，交付异步补」，失败靠补偿队列 / 重试 / 退款兜底。

-- 奖励类型：generic（默认）| virtual | physical | permission | unlock ...
ALTER TABLE reward_catalog ADD COLUMN type TEXT NOT NULL DEFAULT 'generic';
-- 履约方式：none（无需交付）| plugin（由注册了对应 kind 的履约器交付）| manual（人工核销）
ALTER TABLE reward_catalog ADD COLUMN fulfillment_kind TEXT NOT NULL DEFAULT 'none';
-- 商品归属：NULL = 宿主商品；非空 = 由该插件创建（宿主按调用方强制注入，插件不可自报）
ALTER TABLE reward_catalog ADD COLUMN source_plugin_id TEXT;
-- 每人限购：NULL = 不限；> 0 = 每名学生可兑换次数上限
ALTER TABLE reward_catalog ADD COLUMN per_user_limit INTEGER;

CREATE INDEX IF NOT EXISTS idx_reward_catalog_source
  ON reward_catalog(source_plugin_id, status);

CREATE TABLE IF NOT EXISTS reward_fulfillments (
  id TEXT PRIMARY KEY,                    -- ful_ + uuidv7
  redemption_id TEXT NOT NULL,            -- 软关联 reward_redemptions.id
  reward_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  source_plugin_id TEXT,                  -- 商品归属，供履约器与审计归因
  kind TEXT NOT NULL,                     -- = reward_catalog.fulfillment_kind
  status TEXT NOT NULL DEFAULT 'pending', -- pending | fulfilled | failed | refunded
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  payload_json TEXT,                      -- 履约器回执 / 外部单号等
  fulfilled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 一次兑换最多一条履约记录（幂等锚点）
CREATE UNIQUE INDEX IF NOT EXISTS uq_reward_fulfillment_redemption
  ON reward_fulfillments(redemption_id);
CREATE INDEX IF NOT EXISTS idx_reward_fulfillment_retry
  ON reward_fulfillments(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_reward_fulfillment_student
  ON reward_fulfillments(student_id, created_at);

-- DOWN
DROP INDEX IF EXISTS idx_reward_fulfillment_student;
DROP INDEX IF EXISTS idx_reward_fulfillment_retry;
DROP INDEX IF EXISTS uq_reward_fulfillment_redemption;
DROP TABLE IF EXISTS reward_fulfillments;
DROP INDEX IF EXISTS idx_reward_catalog_source;
ALTER TABLE reward_catalog DROP COLUMN per_user_limit;
ALTER TABLE reward_catalog DROP COLUMN source_plugin_id;
ALTER TABLE reward_catalog DROP COLUMN fulfillment_kind;
ALTER TABLE reward_catalog DROP COLUMN type;
