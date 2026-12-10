# 积分商城与内容插件（ext-points-mall / ext-pet / ext-mini-game）

本页说明 Issue IL1B7P 的 M4–M6 交付物：一个**商城框架插件**与两个**可插拔内容插件**。
它们都是第三方 ZIP 插件（源码在 `packages/`，构建产物是可上传安装的 ZIP），用于验证宿主
「积分钱包 → 奖励目录 → 兑换 → 履约 → 内容」这条链路**不需要为每份内容改宿主**。

## 三个插件一览

| 插件 ID           | 源码目录               | 依赖              | 学生视图                 | 教师视图                    | 私有表                            |
| ----------------- | ---------------------- | ----------------- | ------------------------ | --------------------------- | --------------------------------- |
| `ext-points-mall` | `packages/points-mall` | —                 | `student.view`（商城）   | `teacher.panel`（商品管理） | `owned_items`                     |
| `ext-pet`         | `packages/pet`         | `ext-points-mall` | `student.view`（宠物）   | —                           | `pet_state` / `pet_inventory`     |
| `ext-mini-game`   | `packages/mini-game`   | `ext-points-mall` | `student.view`（小游戏） | —                           | `game_profile` / `game_inventory` |

内容插件通过 `manifest.pluginDependencies` 要求商城已安装并激活；未满足时激活被拒。

## 新增端口与能力（相对基线 `a1375505`）

这一轮为商城补的宿主契约，集中列在这里，便于对照代码与权限审计：

| 新增 Token                        | 标识字符串                                   | 引入 | 解析类型 / 用途                                                             |
| --------------------------------- | -------------------------------------------- | ---- | --------------------------------------------------------------------------- |
| `IRewardCatalogAdminServiceToken` | `@openlearn/core:IRewardCatalogAdminService` | M2   | `IRewardCatalogAdminService`：自有商品的 create / update / setStatus        |
| `IRewardFulfillmentRegistryToken` | `@openlearn/core:IRewardFulfillmentRegistry` | M2   | `IRewardFulfillmentRegistry`：按 kind 注册履约器，owner 由宿主注入          |
| `IRewardFulfillmentServiceToken`  | `@openlearn/core:IRewardFulfillmentService`  | M2   | `IRewardFulfillmentService`：履约状态机、重试、退款回收（宿主内部周期调用） |

| 既有端口的新方法                                    | 引入 | 说明                                                                        |
| --------------------------------------------------- | ---- | --------------------------------------------------------------------------- |
| `ICreditRedemptionService.getRedemptions()`         | M1   | 我的兑换（按班级倒序，studentId 由会话派生）                                |
| `ICreditRedemptionService.refund()`                 | M2   | 退款：返分 + 回补库存 + 回收履约，幂等                                      |
| `RedeemInput.source`                                | M2   | 兑换来源归因；插件调用由宿主写成 `plugin:<manifest.id>`                     |
| `IClassRosterService.listStudentClasses(studentId)` | M4   | 该生已入班的最小字段；`student-data:read`，其余名册方法仍 `management:read` |

其他：

- 新能力串 **`reward:manage`**（M3）：受管目录写与履约器注册；读余额 / 目录复用 `student-data:read`，兑换复用 `student-data:write`。
- worker / process 白名单：M3 增 5 个积分 Token，M4 增 `IClassRosterService`；均按「声明 Token + 相关能力」逐项授予，方法级闸门在 `ServiceHost` 执行。
- 宿主 HTTP：`GET /api/classroomflowserver/redemptions`（M1）、`POST /api/classroomflowserver/redemptions/:id/refund` 与 `PATCH /api/classroomflowserver/rewards/:id`（M2）。
- 迁移：`096_reward_points_wallet.sql`（钱包复合索引）、`097_reward_fulfillment.sql`（目录扩列 + `reward_fulfillments`）。

## 用到的宿主接缝

插件**不直接读写** `reward_catalog` / `reward_redemptions` / `student_point_logs`，全部经下列端口：

| 端口（`ctx.services`）      | 关键方法                                              | 能力闸门                                        | 用途                                                            |
| --------------------------- | ----------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------- |
| `roster`                    | `listStudentClasses(studentId)`                       | `student-data:read`                             | 解析「余额/兑换属于哪个班」；其余名册方法仍需 `management:read` |
| `creditRedemption`          | `getBalance` / `redeem` / `getRedemptions` / `refund` | 读 `student-data:read`、写 `student-data:write` | 余额、兑换（宿主原子事务扣款）、我的兑换、退款                  |
| `rewardCatalog`             | `getById` / `listAvailable`                           | `student-data:read`                             | 目录与商品详情                                                  |
| `rewardCatalogAdmin`        | `create` / `update` / `setStatus`                     | `reward:manage`                                 | 管理**自有**商品；`source_plugin_id` 由宿主注入                 |
| `rewardFulfillmentRegistry` | `register(fulfiller)`                                 | `reward:manage`                                 | 注册履约器（`kind` 与商品的 `fulfillment_kind` 对应）           |
| `ctx.db`                    | `ensureTable` / `table`                               | —（仅限插件前缀表）                             | 插件私有数据                                                    |

兑换成功后，宿主在**事务之外**按 `fulfillment_kind` 调用履约器；并发/重试/退款语义见
[积分与奖励数据模型](platform-data-tables.md) 与 `packages/core/di/reward-fulfillment.ts`。

## `ext-points-mall`：商城框架

### 学生面（`student.view → storage/mall.html`）

- 班级下拉（`GET /classes`）→ 余额（`GET /balance`，默认 `reward_credit`）→ 目录（`GET /catalog`）
  → 兑换（`POST /redeem`，`idempotencyKey` 缺省由服务端生成）→ 我的兑换（`GET /redemptions`）。
- 15 秒轮询刷新；`ui.resize` 上报高度；状态用 `aria-live`。

### 教师面（`teacher.panel → storage/admin.html`）

- 列出自有商品（含已下架）：目录端口只能按 id 读、不能枚举，故激活时建私有表 `owned_items`
  记录本插件建过的 id，管理页按 id 逐个读详情。
- 新建商品、改价格/库存/每人限购、上架/下架。

| 方法  | 路径                      | 角色                              | 说明                                               |
| ----- | ------------------------- | --------------------------------- | -------------------------------------------------- |
| GET   | `/classes`                | student                           | 我的班级                                           |
| GET   | `/catalog`                | student / teacher / administrator | 上架商品                                           |
| GET   | `/balance`                | student                           | 余额（`classId` / `dimensionId` 可选）             |
| POST  | `/redeem`                 | student                           | 兑换                                               |
| GET   | `/redemptions`            | student                           | 我的兑换                                           |
| POST  | `/items`                  | teacher / administrator           | 创建自有商品                                       |
| PATCH | `/items/:id`              | teacher / administrator           | 更新自有商品（API 侧）                             |
| GET   | `/admin/items`            | teacher / administrator           | 自有商品清单（含下架）                             |
| POST  | `/admin/items/:id/update` | teacher / administrator           | 视图通道只支持 `api.get/post`，这是 `PATCH` 的别名 |
| POST  | `/admin/items/:id/status` | teacher / administrator           | 上架 / 下架                                        |

能力声明：`student-data:read` / `student-data:write` / `reward:manage`。学生访问管理路由由宿主按
`api.routes[].roles` 拒绝（403）。

## `ext-pet`：第一个内容

- 注册 3 个自有商品：宠物粮（10）/ 逗猫棒（15）/ 进化石（80，每人限 3），`fulfillment_kind = pet-item`。
- 履约器 `pet-item`：兑换成功 → 道具入背包；退款回滚。
- 私有表 `pet_state`（等级/饥饿/心情/经验）与 `pet_inventory`；实现 `onStudentExport` / `onStudentDelete`。
- `GET /pet`、`POST /interact`（`feed` / `play` / `evolve`）。

## `ext-mini-game`：第二个内容（可插拔性验证）

- 注册游戏券（15 积分，`fulfillment_kind = game-item`），履约器发券。
- 私有表 `game_profile`（个人最佳/局数）与 `game_inventory`。
- `GET /game`、`POST /play`：扣 1 张券结算，`score` 必须为 `0..300` 的整数（非法 400 `INVALID_SCORE`，无券 409 `NO_TICKET`）。
- **本轮未改宿主任何代码**——与 `ext-pet` 完全同一套接缝，是「接缝够用」的反证。

## 构建、安装与测试

```bash
pnpm build:points-mall    # → assets/ext-points-mall-<version>.zip
pnpm build:pet            # → assets/ext-pet-<version>.zip
pnpm build:mini-game      # → assets/ext-mini-game-<version>.zip
```

ZIP 只含 `manifest.json` / `index.js` / `storage/*.html`；`storage/` 前缀是安装端落盘条件，
`view` 必须与条目逐字一致。安装走 Plugin Center 上传（第三方插件默认 `process` 档隔离）。

集成测试：

```bash
pnpm exec vitest run server/__tests__/ext-points-mall-plugin.test.ts \
  server/__tests__/ext-pet-plugin.test.ts \
  server/__tests__/ext-mini-game-plugin.test.ts
```

## 边界

- **owner 由宿主注入**：商品的 `source_plugin_id`、履约器 owner、发放来源都按插件 `manifest.id` 强制写入，
  插件不可自报；插件只能管理 / 注销自己的商品与履约器。
- **不给内容开特例**：接入新内容若需要改宿主，说明接缝有漏，应补宿主端口而不是给某个内容加分支
  （M6 的验收口径）。
- **判定位置**：小游戏的计分在浏览器，服务端只挡明显异常的数值，不是权威反作弊；需要权威判定时应放到宿主服务端。
- **卸载语义**：商品保留（避免兑换记录孤儿化），插件私有表按 `dataPolicy` 处理。
