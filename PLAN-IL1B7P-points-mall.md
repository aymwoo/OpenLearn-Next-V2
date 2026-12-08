# 积分商城规划：通用框架 + 可插拔内容（电子宠物 / 小游戏）

> **Issue**：https://gitee.com/aymwoo/openlearn-next/issues/IL1B7P
> **基线**：`origin/main` @ `a1375505`（!172）。调查起点为 `cac7961d`（!171）；期间 `origin/main` 前进 1 个提交、本地 `main` 另有 2 个未推送提交（`774c7252`、`b5691fed`），均为课堂 / 学案前端改动，**未触及**积分 / 奖励 / 插件 / 迁移相关文件，故本文的 `file:line` 引用仍然有效。
> **调查方式**：只读静态代码调查 + 三次只读实测（`CAPABILITIES` 实际 36 条；本地开发库积分维度分布；`audit-tools/extract_slots.py` 槽位基线）。**未运行测试、未启动服务、未修改任何代码。**
> **状态**：规划稿，尚未实现。实现另开分支 `codebuddy/IL1B7P-points-mall`。

---

## 0. 决策与一句话结论

已确认的四项决策：

| 维度     | 决策                                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 形态     | 通用商城框架，电子宠物 / 小游戏作为**可插拔内容**                                                                                               |
| 交付形态 | **独立第三方插件（ZIP 安装）**，不走内置插件、不走宿主原生页面                                                                                  |
| 积分口径 | 只消费现有积分流水 `student_point_logs`；**不动**点名金币（`student_rollcalls.reward_coins`）与课堂 quiz 积分（`lesson_quiz_submissions` 聚合） |
| 本轮交付 | 本规划文档 + Gitee Issue IL1B7P                                                                                                                 |

**一句话结论**：平台已经有「发分 → 余额 → 目录 → 事务兑换」的完整后端地基，缺的是**履约这一层**，以及**让第三方插件能安全触达它的宿主扩展点**。因此本规划分两条腿走：宿主补底座（M1–M3），插件做商城与内容（M4–M6）。**M3 不做完，第三方插件路线走不通**——这不是配置问题，是白名单结构问题（见 §2.2）。

---

## 1. 现状：平台已经有什么

### 1.1 数据模型（5 张表）

| 表                     | 角色                       | 关键点                                                                                                                                          |
| ---------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `student_point_logs`   | 积分流水，**余额唯一真相** | `SUM(delta_points)` 聚合，无账户表、无快照；余额按 `(student_id, class_id, dimension_id)` 三元组隔离（`migrations/000_initial_schema.sql:267`） |
| `credit_awards`        | 发放幂等凭据               | 唯一索引 `(student_id, idempotency_key)`；`point_log_id` 是审计桥梁（`migrations/059_credit_awards.sql`）                                       |
| `reward_catalog`       | 奖励目录（16 列）          | 价格 / 库存（NULL = 不限量）/ `redeemed_count` / 上下架 / `eligibility_json` / 有效期 / 排序（`migrations/058_reward_catalog.sql:8-31`）        |
| `reward_redemptions`   | 兑换记录                   | 唯一索引 `(student_id, idempotency_key)`；带 `balance_before/after` 快照与 `reward_name` 快照（`migrations/057_reward_redemptions.sql`）        |
| `pending_side_effects` | 失败补偿队列               | 事件发布失败自动重试，指数退避，达上限转 `dead`（`migrations/060_pending_side_effects.sql`、`packages/core/di/side-effect-worker.ts`）          |

维度（`dimensionId`）是**字符串标签**，只有内存注册表 `PointsDimensionRegistry`（内置 `attendance` / `progress` / `assignment` / `exam`），**没有维度表**；发放与兑换链路都不校验维度是否已注册。

### 1.2 服务与端口

| 服务                      | 端口 / Token                                                              | 关键语义                                                                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PointsLedgerService`     | `IPointsLedgerServiceToken`                                               | `addPoints`（async）/ `addPointsSync`（**专供塞进 better-sqlite3 同步事务**）/ `getStudentTotalByDimension` / `getStudentDimensionSummary`。**账本层无幂等**，幂等全在上层两张表                                            |
| `CreditAwardService`      | `ICreditAwardServiceToken`                                                | 来源白名单 9 个内置值 + `plugin:<id>`（`credit-award-service.ts:18-30`）；事务内幂等（命中且参数一致 → 幂等返回；不一致 → `DUPLICATE_AWARD`）；学生班级归属校验；事务后 fire-and-forget 发 `points.awarded`，失败进补偿队列 |
| `RewardCatalogService`    | `IRewardCatalogServiceToken`（对外类型是只读端口 `IRewardCatalogReader`） | `create` / `getById` / `listAvailable`（**裸列表，不做资格判定**）/ `setStatus` / `resolveForRedeem`（兑换前权威定价 + 资格校验）/ `consumeStock`（必须在外部事务内）。**没有 update / delete**                             |
| `CreditRedemptionService` | `ICreditRedemptionServiceToken`                                           | 单事务：幂等查 → 读余额 → 目录权威定价 → 余额校验 → 写负流水 → 写兑换记录 → 扣库存，全成全败（`credit-redemption-service.ts:118`）。默认维度 `reward_credit`（`:24`）。事务后发 `reward.redeemed`                           |

三个 Token 都已导出到插件 SDK（`packages/plugin-sdk/index.ts`），都已在内核注册（`packages/core/kernel/index.ts:306-322`），都已在 `PLUGIN_RESOLVABLE_TOKENS`（`packages/core/di/interfaces.ts:1840-1842`）。

### 1.3 HTTP 面（7 个端点，全在 `server/routes/classroomflowserver.ts`）

| 端点                       | 权限                     | 说明                                                                                               |
| -------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------- |
| `POST /awardCredits`       | `class-staff` + 班级归属 | HTTP 通道**不接受 `plugin:*` 来源**（无插件身份）；教师一律记 `manual`，仅管理员可指定其它内置来源 |
| `GET /rewards`             | authenticated            | 学生侧自动过滤无库存 / 角色不符项                                                                  |
| `GET /rewards/:id`         | authenticated            | 学生视角下架 / 未开始 / 已过期一律 404                                                             |
| `POST /rewards`            | **admin**                | 创建商品                                                                                           |
| `POST /rewards/:id/status` | **admin**                | 上下架                                                                                             |
| `POST /redeem`             | `self` + 班级成员        | **`studentId` 服务端从会话派生**；**不接受客户端切换维度**                                         |
| `GET /credits/summary`     | `self`                   | 余额（默认维度 `reward_credit`）                                                                   |

另有两条不在此文件的积分端点：`POST /api/students/:studentId/points`（`server/routes/grading.ts:244`）与 `GET /api/students/:studentId/points-logs`（`:292`）。

### 1.4 事件与实时

| 事件              | producer                                                                                                                                                                              | socket 路由                                                                                  | 投递范围              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------- |
| `points.awarded`  | `CreditAwardService.award`（payload 含 `balanceAfter` / `source`）**和** `grading.ts:274`（payload 是完整 `PointLogItem`，无 `balanceAfter` / `source`）—— **两个 producer 形状不同** | ✅ `classroom:points_awarded`（`server/event-routing.ts:568-580`）                           | 获得者本人 + 教师房间 |
| `reward.redeemed` | `CreditRedemptionService`（事务成功后，失败进补偿队列）                                                                                                                               | ❌ **无路由**（文档自认「待接入实时路由」，`docs/agent/reference/command-and-event.md:558`） | —                     |

事件全部落 `events` 审计表，默认 90 天保留期清理。

### 1.5 前端现状

- **商城前端为零**：`src/` 内没有任何一处调用 `/api/classroomflowserver/(rewards|redeem|credits)`。
- 积分相关 UI 只有三类，且**全在教师侧或课堂瞬时提示**：课堂 toast（仅被加减分的学生本人，`src/hooks/useClassroomSocket.ts`）、教师积分榜 / 归因弹窗、教师成长档案弹窗。**学生端没有任何常驻积分入口**。
- `src/store/pointsLedgerStore.ts` 是**纯事件信号**（`lastEvent` + `version` + `subscribe`），**不含余额**，目前只有 1 个消费端（教师侧成长档案弹窗）。
- 学生端没有侧边栏（`nav.item` 槽位对学生无效）；可用入口是顶栏头像菜单 `nav.user_menu`、学生仪表盘、悬浮快捷菜单 `student.quick_actions.*`。

### 1.6 插件侧现状

- 第三方 ZIP 插件**强制降级到 `process` 隔离模式**（`packages/core/plugin-host/execution-policy.ts:131-152`）。
- **可视沙箱已落地**（v0.7.6+）：`contributes[*].view` → `src/components/PluginSandboxIframeView.tsx` 渲染**真正可见**的 HTML 面板。`packages/plugin-sdk/scaffold/templates/full-stack/src/frontend.tsx` 里那句「第三方插件前端无法渲染面板」**已过时**（它对 `frontend.js` 隐藏沙箱仍成立，对 `view` 不成立）。
- `view` **只在 6 个槽位有效**：`teacher.panel` / `teacher.tab` / `teacher.dashboard.widget` / `student.view` / `student.lesson.tool` / `student.classroom.overlay`。往其它槽位写 `view` 会被 zod **静默 strip**（`docs/agent/tutorial/sandbox-view.md`）。
- ZIP 只有 `storage/` 前缀的条目会落盘，URL 为 `/plugins/<安装 UUID>/storage/*.html`。
- 插件前端 iframe 是 opaque origin（无 `allow-same-origin`）：**不能直连宿主 REST**（桥会把路径重写为 `/api/plugins/<pluginId>/<subpath>`）、**没有 socket**（官方结论：实时只能轮询 2–5 秒）、`init` 上下文里**没有积分余额**。
- 插件 HTTP 面：`manifest.api.routes` → `/api/plugins/:pluginId/*`（`server/routes/plugin-api-gateway.ts`），默认要求登录、`roles` 白名单、限流 120 次/分、请求体 1MB、超时 5s、**不透传 cookie**、受全局 CSRF 保护。插件能拿到 `actor.userId`（学生场景即 studentId）。
- 插件数据库：`ctx.db.ensureTable` / `ctx.db.table` → 实际表名 `plugin_<uuid>_<name>`；可建多表、可存 JSON；卸载默认 `keep`，`purge` 需二次确认。
- 学生数据钩子：`onStudentExport` / `onStudentDelete`（`packages/plugin-sdk/openlearn.d.ts:1238-1239`），由 `server/services/roster-service.ts:678` 的级联删除调度。
- 宿主预留但**无实现**的商城槽位注释：`student.dashboard.hero_widget`（「积分虚拟商城展位」，`src/features/student/StudentDashboardPanel.tsx:402`）、`class.tab`（「班级积分商城」，`src/plugin-host/types.ts:170`）。**这两个槽位都不在 `view` 白名单里**，第三方插件用不了。

---

## 2. 缺口

### 2.1 商城领域缺口（做「商城」必须补）

| #   | 缺口                                                   | 证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 影响                                                                    |
| --- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| G1  | 无奖励类型 / 交付方式字段                              | `migrations/058_reward_catalog.sql:8-31`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 无法区分虚拟物品 / 实物 / 权限 / 游戏解锁卡                             |
| G2  | 无履约表、无履约服务、无交付回调                       | 全仓 grep `fulfillment\|履约\|发货\|delivery_status` 无匹配                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 兑换成功即结束，买了什么都没发生                                        |
| G3  | 兑换无状态机                                           | `credit-redemption-service.ts:213` 硬编码 `'completed'`                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 无待发放 / 已发放 / 已退款                                              |
| G4  | 无退款流程                                             | `reward_refund` 只在白名单（`credit-award-service.ts:27`），无实现                                                                                                                                                                                                                                                                                                                                                                                                                                              | 误兑无法撤销                                                            |
| G5  | 无「我的兑换」读接口                                   | 表与两个索引已备好（`migrations/057_reward_redemptions.sql:34-39`），无 SELECT                                                                                                                                                                                                                                                                                                                                                                                                                                  | 学生看不到买了什么                                                      |
| G6  | 目录无 update / delete                                 | `reward-catalog-service.ts:79`、`:147`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 改价 / 改名只能下架重建                                                 |
| G7  | 无每人限购                                             | `packages/core/di/__tests__/credit-redemption.test.ts:147-166` 证实可无限重复兑换                                                                                                                                                                                                                                                                                                                                                                                                                               | 可刷                                                                    |
| G8  | 余额无下限保护                                         | `points-ledger-service.ts:101-112` 无 clamp                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 负 delta 可把余额打成负数                                               |
| G9  | 流水无 `(student_id, class_id, dimension_id)` 复合索引 | `migrations/014_performance_indexes.sql:12` 只有单列                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 余额聚合靠全表 SUM                                                      |
| G10 | `reward.redeemed` 无 socket 路由                       | `server/event-routing.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 兑换成功前端无感知                                                      |
| G11 | **影子维度至少 7 个，且与商城货币维度完全不相交**      | 注册表内置只有 `attendance` / `progress` / `assignment` / `exam`（`points-dimension-registry.ts:11-44`）；而教师端实际发 `logic_clarity` / `creative_bonus` / `brave_speech` / `peer_help`（`src/features/classroom/ClassroomAttributionModal.tsx:46-91`、`ClassroomLeaderboardModal.tsx:220`）、演示数据发 `diligence`（`server/services/demo-data.ts:2417`）、学案批阅裸写 `xuean_activity`（`server/routes/lesson-activities.ts:1555`）、兑换与余额默认 `reward_credit`（`credit-redemption-service.ts:24`） | **商城余额恒为 0**（见 R2）；维度列表 UI 里看不到任何一个实际在用的维度 |

### 2.2 插件可达性缺口（第三方插件路线的**阻塞项**）

| #      | 阻塞                                                                                | 证据                                                                                                                                                                                              | 后果                                                                          |
| ------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **B1** | 隔离插件**拿不到**发放 / 目录 / 兑换三个服务                                        | worker 白名单 `POINTS_SERVICE_TOKENS` 只含 `IPointsDimensionRegistry` + `IPointsLedgerService`（`packages/core/worker-runtime/worker-manager.ts:107-110`），`ALL_SERVICE_TOKENS` 同（`:100-104`） | 第三方插件**无法做兑换**（无目录定价 / 库存 / 兑换记录 / 幂等），只能裸写流水 |
| **B2** | 积分三服务**没有任何能力闸门**                                                      | `wrapPluginRuntimeService` 未包装这三个 Token，末尾 `return raw`（`packages/core/plugin-host/context-builder.ts:934`）；`service-host.ts` 只拦 `IPointsLedgerService`（`:1266-1281`）             | inline 插件裸奔、隔离插件不可达——两头都不对                                   |
| **B3** | 插件无法写宿主奖励目录                                                              | 对外类型只读（`interfaces.ts:736-739`）；`create()` 仅被 admin 路由调用                                                                                                                           | 内容插件无法上架自己的商品                                                    |
| **B4** | 插件订阅积分事件**无门禁**                                                          | 受控清单只有两个进度事件（`packages/core/plugin-host/progress-event-policy.ts:17`）                                                                                                               | 任何插件都能拿到全平台学生的积分流水 payload                                  |
| **B5** | `TOKEN_TO_SHORT_NAME` 无积分短名                                                    | `packages/core/worker-runtime/bootstrap/sections/message-handler.ts:267-276`                                                                                                                      | 即使放开白名单，隔离插件 `ctx.services.*` 也取不到                            |
| **B6** | `reward_catalog` / `reward_redemptions` / `credit_awards` **不在** sql-guard 黑名单 | `packages/core/plugin-host/sql-guard.ts:13-59` 只含 `student_point_logs`                                                                                                                          | 目前靠插件表前缀规则挡住，缺纵深防御                                          |
| **B7** | 插件兑换会**绕过班级归属校验**                                                      | `redeem()` 只校验必填字段（`credit-redemption-service.ts:104-115`），归属校验在宿主路由 `authorizeClass`                                                                                          | 端口包装层必须补                                                              |
| **B8** | 兑换流水来源写死 `classroomflowserver`                                              | `credit-redemption-service.ts` 内 `addPointsSync(..., 'classroomflowserver')`                                                                                                                     | 插件发起的兑换，审计归因会失真                                                |

> **附带发现（死代码）**：`computeAllowedWorkerTokens` 里 `hasPointsCap` 判定 `c === 'points' || c.startsWith('points:')`（`worker-manager.ts:173`），而 `CAPABILITIES` 运行期实测 **36 条、无任何 `points*`**（`packages/core/capability/catalog.ts`）。该分支对合法 manifest 永远是 false，实际只能靠 `requires` 声明放行。顺带：`docs/reference/plugin-capability-matrix.md` 写的「33 条」已过时。

### 2.3 一致性 / 治理缺口

| #   | 缺口                                            | 证据                                                                                                                                                                                                                                                   |
| --- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| W1  | **4 条并行积分写入口**，只有 1 条走统一服务     | `credit-award-service.ts`（统一）/ `server/routes/grading.ts:244`（无幂等、**客户端可自报 `pluginId`**、自建事件 payload）/ `server/routes/lesson-activities.ts:1554`（裸 INSERT，维度硬编码 `xuean_activity`，无事件）/ 插件 `pointsLedger.addPoints` |
| W2  | `points.awarded` 两个 producer payload 形状不同 | `credit-award-service.ts` vs `grading.ts:274`                                                                                                                                                                                                          |
| W3  | 目录写操作 admin-only，教师无法管理             | `classroomflowserver.ts:171`、`:195`                                                                                                                                                                                                                   |
| W4  | 迁移注释与代码不一致                            | `migrations/059_credit_awards.sql:14` 写 7 个来源，代码 9 个                                                                                                                                                                                           |

---

## 3. 目标架构

### 3.1 三层

```
┌─ 内容插件（第三方 ZIP，可插拔）──────────────────────────┐
│  ext-pet（电子宠物）  ext-minigame（小游戏）  …           │
│  注册自己的商品 + 履约器 + 自己的界面                      │
└───────────────┬───────────────────────────────────────────┘
                │ 宿主端口（受能力门禁 + 审计）
┌─ 商城框架插件（第三方 ZIP）───────────────────────────────┐
│  ext-points-mall                                          │
│  目录浏览 / 兑换 / 我的兑换 / 余额 / 商品管理              │
│  界面挂 student.view（可视沙箱 HTML）                      │
└───────────────┬───────────────────────────────────────────┘
                │ 宿主端口
┌─ 宿主底座（本次要补的）───────────────────────────────────┐
│  积分流水 · 发放 · 目录 · 兑换（已有）                     │
│  + 履约注册表 / 履约表与状态机 / 受管目录写端口（新增）    │
│  + 插件可达性与能力闸门 / 事件门禁 / socket 路由（新增）   │
└───────────────────────────────────────────────────────────┘
```

**为什么宿主做枢纽、插件之间不直接通信**：内容插件与商城插件都只跟宿主端口打交道，宿主按 `source_plugin_id` / 履约器 `owner` 做隔离（照 `SubmissionAdapter.descriptor.owner`、`classroom` channel owner 的既有做法——**owner 由宿主注入，插件不可自报**）。这样内容插件与商城插件之间不需要插件间 RPC，卸载其中一个不会拖垮另一个。

### 3.2 端到端数据流

```
教师发分 ──► CreditAwardService.award ──► student_point_logs ──► points.awarded ──► socket（本人+教师）
                                              │
学生浏览商城 ──► 插件路由 ──► IRewardCatalogReader.listAvailable
                                              │
学生兑换 ──► 插件路由 ──► ICreditRedemptionService.redeem（单事务：余额/定价/负流水/记录/库存）
                                              │ 事务提交后
                                              ├─► reward.redeemed 事件 ──► socket（补路由）
                                              └─► 履约：按 fulfillment_kind 找履约器
                                                     ├─ 成功 ──► reward_fulfillments.status=fulfilled ──► reward.fulfilled 事件
                                                     └─ 失败 ──► pending_side_effects 重试 ──► 超限转人工 / 退款
```

**关键约束**：履约**必须在兑换事务之外**执行。兑换事务是 better-sqlite3 同步事务，而履约器是插件 RPC（异步），塞不进去。因此语义是「钱先原子扣完，交付异步补」，失败靠补偿队列 + 退款兜底。

### 3.3 被否决的方案（记录理由）

| 方案                                         | 否决理由                                                                                                                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 宿主原生商城页面                             | 与「独立第三方插件」的决策冲突；且商城 UI 会长期占用宿主前端维护预算                                                                                                    |
| 内置插件（`packages/plugins/*`）             | 权限最全、最省事，但与决策冲突。**若将来改主意，这是成本最低的路径**：inline 可直连积分服务、无沙箱实时限制                                                             |
| 插件自建 `shop.redeem` 命令并标 `isHighRisk` | 每次兑换都会进 `pending_commands` 等管理员审批（`packages/core/kernel/index.ts` 的高危拦截器），学生自助兑换会被拦死。幂等应由 `idempotency_key` 唯一索引承担，不是审批 |
| 让插件直查宿主表                             | sql-guard 前缀规则会拒绝；且绕过定价 / 库存 / 幂等                                                                                                                      |

---

## 4. 数据模型草案

> 迁移序号从 **096** 起（当前最大 095）。改迁移后必须跑 `pnpm db:gen-golden` 与 `pnpm db:gen-tables`，并同步 `migrations/README.md`；`server/__tests__/schema-golden.test.ts` 会对账。已应用的迁移**不可改名 / 修改**（checksum 台账会检出漂移）。

### 4.1 `reward_catalog` 扩列

```sql
-- 096_reward_fulfillment.sql（草案）
ALTER TABLE reward_catalog ADD COLUMN type TEXT NOT NULL DEFAULT 'generic';
-- 履约方式：none（无需交付）| plugin（由注册了对应 kind 的履约器交付）| manual（人工核销）
ALTER TABLE reward_catalog ADD COLUMN fulfillment_kind TEXT NOT NULL DEFAULT 'none';
-- 商品归属：NULL = 宿主商品；非空 = 由该插件创建（宿主按调用方强制注入，插件不可自报）
ALTER TABLE reward_catalog ADD COLUMN source_plugin_id TEXT;
-- 每人限购：NULL = 不限
ALTER TABLE reward_catalog ADD COLUMN per_user_limit INTEGER;

CREATE INDEX IF NOT EXISTS idx_reward_catalog_source ON reward_catalog(source_plugin_id, status);
```

### 4.2 `reward_fulfillments` 新表

```sql
CREATE TABLE IF NOT EXISTS reward_fulfillments (
  id TEXT PRIMARY KEY,                 -- ful_ + uuidv7
  redemption_id TEXT NOT NULL,         -- 软关联 reward_redemptions.id
  reward_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  kind TEXT NOT NULL,                  -- = reward_catalog.fulfillment_kind
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | fulfilled | failed | refunded
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  payload_json TEXT,                   -- 履约器回执 / 外部单号等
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
```

### 4.3 兑换状态机：建议**不动兑换事务**

现状 `reward_redemptions.status` 恒为 `'completed'`，且兑换事务的原子性（余额 / 流水 / 记录 / 库存）已由单测钉住。**建议把「钱」和「货」分开**：

- `reward_redemptions` 继续表示**资金事实**（`completed` = 已扣款成功）；
- 交付状态全部由 `reward_fulfillments.status` 承载；
- 只有**退款**时才把 `reward_redemptions.status` 改成 `refunded`，同时走 `CreditAwardService.award(source='reward_refund')` 返还积分 + 回补库存 + 调履约器 `refund()`。

备选方案（不推荐）：把兑换事务内的 status 改成 `pending_fulfillment`，履约成功再改 `completed`。这会让「兑换是否成功」依赖异步履约，破坏现有幂等与前端语义。

### 4.4 索引补齐

```sql
CREATE INDEX IF NOT EXISTS idx_student_point_logs_wallet
  ON student_point_logs(student_id, class_id, dimension_id);
```

---

## 5. 端口与插件契约草案

### 5.1 宿主新增端口

```ts
// packages/core/di/interfaces.ts（草案）

/** 受管目录写端口：插件只能操作自己 source_plugin_id 的商品 */
export interface IRewardCatalogAdminService {
  create(input: {
    id: string;
    name: string;
    nameEn?: string;
    description?: string;
    icon?: string;
    color?: string;
    costPoints: number;
    stock?: number | null;
    eligibility?: RewardEligibility;
    availableFrom?: number | null;
    availableUntil?: number | null;
    sortOrder?: number;
    type?: string;
    fulfillmentKind?: string;
    perUserLimit?: number | null;
    // source_plugin_id 不在入参里：由包装层按调用方 pluginId 注入
  }): RewardItem;
  update(id: string, patch: Partial<RewardCreateInput>): RewardItem | null; // 非自有商品 → 拒绝
  setStatus(id: string, status: 'active' | 'inactive'): boolean;
}
export const IRewardCatalogAdminServiceToken = new Token<IRewardCatalogAdminService>(
  '@openlearn/core:IRewardCatalogAdminService',
);

/** 履约器：内容插件注册，宿主按 kind 分发 */
export interface RewardFulfiller {
  /** 与 reward_catalog.fulfillment_kind 对应；owner 由宿主注入 */
  readonly kind: string;
  fulfill(input: {
    redemptionId: string;
    rewardId: string;
    studentId: string;
    classId: string;
    payload: unknown; // 商品自定义配置（来自目录扩展字段或插件自有表）
  }): Promise<{ ok: true; ref?: string } | { ok: false; retryable: boolean; message: string }>;
  /** 退款时回滚交付（可选） */
  refund?(input: { redemptionId: string; rewardId: string; studentId: string }): Promise<void>;
}

export interface IRewardFulfillmentRegistry {
  register(fulfiller: RewardFulfiller): Disposable; // 停用时宿主按 owner 自动注销
  list(): Array<{ kind: string; owner: string }>;
}
export const IRewardFulfillmentRegistryToken = new Token<IRewardFulfillmentRegistry>(
  '@openlearn/core:IRewardFulfillmentRegistry',
);
```

**包装层必须做的四件事**（照 `service-host.ts:1266-1281` 的 `IPointsLedgerService` 模式）：

1. 能力校验：读余额 / 读目录 `student-data:read`；兑换、目录写 `student-data:write`（+ 新增 `reward:manage`）；
2. 审计：先落 `plugin.student_data_access` 再抛错（被拒调用也要留痕）；
3. **班级归属校验**（B7）：`redeem()` 本身不校验，端口层必须补；
4. **owner 注入**：`source_plugin_id` 与履约器 owner 一律由宿主按 `pluginId` 注入。

### 5.2 能力串

建议新增一条 `reward:manage`（写自己名下的商品 / 注册履约器），读余额与兑换复用既有 `student-data:read` / `student-data:write`。

新增能力串**必须**加进 `packages/core/capability/catalog.ts` 的 `CAP` / `CAPABILITIES`（唯一权威源），并同步 `docs/reference/plugin-capability-matrix.md`——有 `catalog-parity` 测试守卫。顺带修正该文档「33 条」的过期计数（实际 36）。

### 5.3 商城框架插件 manifest 草案

```json
{
  "id": "ext-points-mall",
  "name": "积分商城",
  "version": "0.1.0",
  "main": "index.js",
  "engines": { "openlearn": ">=<宿主版本>" },
  "requires": [
    "@openlearn/core:ICreditRedemptionService@^1.0.0",
    "@openlearn/core:IRewardCatalogService@^1.0.0",
    "@openlearn/core:IRewardCatalogAdminService@^1.0.0"
  ],
  "capabilitiesProposed": ["student-data:read", "student-data:write", "reward:manage"],
  "subscribes": ["reward.redeemed", "reward.fulfilled"],
  "api": {
    "routes": [
      { "method": "GET", "path": "/catalog", "auth": true, "roles": ["student", "teacher", "administrator"] },
      { "method": "GET", "path": "/balance", "auth": true, "roles": ["student"] },
      {
        "method": "POST",
        "path": "/redeem",
        "auth": true,
        "roles": ["student"],
        "rateLimit": { "max": 20, "windowMs": 60000 }
      },
      { "method": "GET", "path": "/redemptions", "auth": true, "roles": ["student"] },
      { "method": "POST", "path": "/items", "auth": true, "roles": ["teacher", "administrator"] }
    ]
  },
  "contributes": {
    "student.view": [{ "id": "points-mall", "label": "积分商城", "view": "storage/mall.html" }]
  }
}
```

### 5.4 内容插件 manifest 草案（电子宠物）

```json
{
  "id": "ext-pet",
  "name": "电子宠物",
  "version": "0.1.0",
  "main": "index.js",
  "pluginDependencies": ["ext-points-mall"],
  "requires": [
    "@openlearn/core:IRewardCatalogAdminService@^1.0.0",
    "@openlearn/core:IRewardFulfillmentRegistry@^1.0.0"
  ],
  "capabilitiesProposed": ["reward:manage", "student-data:read"],
  "contributes": {
    "student.view": [{ "id": "pet", "label": "我的宠物", "view": "storage/pet.html" }]
  }
}
```

`pluginDependencies` 要求被依赖插件已 `ACTIVE`，否则激活被拒（`packages/core/esm-loader/manifest-schema.ts:1389`、`packages/core/plugin-host/lifecycle.ts`）。

---

## 6. 前端与实时

| 议题         | 结论                                                                                                                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 商城页面挂哪 | `student.view`（学生仪表盘「扩展应用视图」卡片，`slotProps` 自动注入 `studentId` / `studentName`）。**只有 6 个槽位吃 `view`**，学生侧另可用 `student.lesson.tool`（课中工具条）与 `student.classroom.overlay`（课堂浮层）                               |
| 想放首屏挂件 | `student.dashboard.hero_widget` 注释虽写「积分虚拟商城展位」，但**不支持 `view`**，第三方插件用不了；要走这条路得先给宿主加该槽位的 `view` 支持                                                                                                          |
| 资源         | ZIP 只有 `storage/` 落盘；可视沙箱 CSP 允许 `https:` / `data:` / `blob:` 资源（图片、音频可用），**字体仅 `self` + `data:`**                                                                                                                             |
| 余额从哪来   | `init` 上下文**不含积分余额**，必须由插件自己的路由调后端拿                                                                                                                                                                                              |
| 实时         | 插件前端**无 socket**。方案二选一：① 轮询插件自有路由（2–5s，官方建议）；② 插件 SSE（`ctx.http.stream`，`packages/core/plugin-host/http-router.ts:150`）。**宿主侧仍应补 `reward.redeemed` / `reward.fulfilled` 的 socket 路由**，供宿主前端与教师端使用 |
| 可见性       | 教师可用 `student-ui-policy` 的 `hiddenPlugins` / `hiddenExtensions` 隐藏商城或某个内容插件，**零契约改动**；站点级总开关需新迁移 + `/api/feature-flags` 扩展（参考 `migrations/068_product_feature_toggles.sql` 的 NULL 语义）                          |
| 前端规范     | 涉及 iframe / 弹窗 / 动效 / 无障碍的宿主改动，按 `AGENTS.md` 先查 `modern-web-guidance`；宠物动效需 `prefers-reduced-motion` 降级                                                                                                                        |

---

## 7. 安全与隐私

| 项       | 要求                                                                                                                                                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 身份     | 兑换的 `studentId` **一律服务端从会话派生**（宿主路由已如此，`classroomflowserver.ts:228`）；插件端口层同样禁止自报                                                                                       |
| 能力闸门 | 三个积分 Token + 新增两个端口都要有包装层（读 `student-data:read`、写 / 兑换 `student-data:write`、目录写 `reward:manage`），缺能力**先审计再抛错**                                                       |
| 事件订阅 | `points.awarded` / `reward.redeemed` / `reward.fulfilled` 纳入受控订阅清单（要求 `student-data:read` + manifest `subscribes`），或只允许订阅本人 `studentId` 的事件                                       |
| SQL      | 三张奖励表加进 `sql-guard.ts` 黑名单做纵深防御（当前靠前缀规则）；生产如启用 `OPENLEARN_SQL_GUARD_ALL_MODES=1` 可让 inline 插件也受守卫（`packages/core/plugin-host/inline-db-guard.ts:26-29`，默认关闭） |
| 高危审批 | 商城兑换命令**不要**标 `isHighRisk`（会进 `pending_commands` 等人工审批）；幂等靠 `(student_id, idempotency_key)` 唯一索引                                                                                |
| 风控     | 补每人限购（G7）、余额下限（G8）、发放频控；插件侧限流用 `manifest.api.routes[].rateLimit`                                                                                                                |
| 学生删除 | 宿主表已在级联事务内（`roster-service.ts:678`）；内容插件**必须**实现 `onStudentDelete` 清理宠物数据，`onStudentExport` 参与导出                                                                          |
| 卸载     | 插件私有表默认 `keep`、`purge` 需二次确认；`reward_redemptions.reward_id` 是软关联，**建议商城插件卸载时把自己的商品置 `inactive` 而不是删除**，避免兑换记录孤儿化                                        |
| 履约幂等 | `reward_fulfillments` 对 `redemption_id` 唯一；履约器必须能承受重复调用（补偿队列会重试）                                                                                                                 |

---

## 8. 分期计划

> 规模用 T-shirt（**不含日历承诺**，排期由维护者定）。每期独立分支 + Gitee PR，正文带 `Closes: https://gitee.com/aymwoo/openlearn-next/issues/IL1B7P`。

### M1 积分闭环收口（可独立先行，低风险）｜S–M

**目标**：把「钱」这一侧修干净，不引入新概念。

- **先定商城货币口径**（R2 / G11）：教师发分维度与 `reward_credit` 不相交，必须先决策「统一迁移 / 汇总计余额 / 显式选择」之一，否则商城余额恒为 0
- `reward_credit` 正式注册进 `PointsDimensionRegistry`（G11），并把教师端实际在用的维度一并纳入治理
- 收敛 4 条写入口到 `CreditAwardService.award`（W1）：`grading.ts:244`、`lesson-activities.ts:1554`、插件 `pointsLedger.addPoints` 的包装层补幂等键
- 统一 `points.awarded` payload 形状（W2）
- 补 `reward.redeemed` socket 路由（G10）、「我的兑换」读接口（G5）、流水复合索引（G9）
- 三张奖励表进 sql-guard 黑名单（B6）

**改动面**：`packages/core/di/*`、`server/routes/grading.ts`、`server/routes/lesson-activities.ts`、`server/event-routing.ts`、`server/routes/classroomflowserver.ts`、`packages/core/plugin-host/sql-guard.ts`、新迁移 096（索引）
**验收**：现有积分单测全绿 + 新增「四条写入口均幂等」用例；`socket-event-scope.test.ts` 覆盖 `reward.redeemed` 投递范围（本人 + 教师，其他学生收不到）；**新增端到端口径用例：教师按现有 UI 发一次分后，学生商城余额必须 > 0**

### M2 履约底座（商城框架核心）｜M

**目标**：让「买了什么」能真正交付，且内容可插拔。

- `reward_catalog` 扩列 + `reward_fulfillments` 表 + 履约状态机（G1–G3）
- `IRewardFulfillmentRegistry` + `IRewardCatalogAdminService`（含 owner 注入与自有商品隔离）
- 兑换事务后触发履约（**事务外**，失败进 `pending_side_effects`）；退款服务（G4，白名单已开）
- 新事件 `reward.fulfilled` + socket 路由；目录 `update`（G6）、每人限购（G7）
- 修兑换流水来源写死问题（B8），使插件发起的兑换可归因

**改动面**：`packages/core/di/{interfaces,reward-catalog-service,credit-redemption-service}.ts`、新 `reward-fulfillment-*`、`packages/core/kernel/index.ts`、`server/routes/classroomflowserver.ts`、`server/event-routing.ts`、`packages/plugin-sdk/{index.ts,openlearn.d.ts}`、新迁移
**验收**：履约成功 / 可重试失败 / 不可重试失败 / 退款四条路径各有单测；`reward_fulfillments` 唯一约束保证重复履约不双发

### M3 插件可达性与门禁（M4 的前置，**阻塞项**）｜M

**目标**：让第三方插件**能**触达积分能力，且**受控**。

- worker 白名单：三个积分 Token + 两个新端口进 `POINTS_SERVICE_TOKENS` / `ALL_SERVICE_TOKENS`，按能力条件授予（B1）
- `TOKEN_TO_SHORT_NAME` 补短名（B5）
- `service-host.ts` 与 `context-builder.ts` 双侧能力闸门 + 审计 + **班级归属校验**（B2、B7）
- 积分事件订阅纳入受控清单（B4）
- 新增能力串进 `catalog.ts` + 同步能力矩阵文档（含修正 33 → 36）
- 清理 `worker-manager.ts:173` 的 `points` / `points:*` 死分支（或补齐对应能力串）

**改动面**：`packages/core/worker-runtime/{worker-manager,service-host}.ts`、`.../bootstrap/sections/message-handler.ts`、`packages/core/plugin-host/{context-builder,progress-event-policy}.ts`、`packages/core/capability/catalog.ts`、`docs/reference/plugin-capability-matrix.md`、`docs/agent/contracts/tokens.json`（`python3 audit-tools/agent_facts.py`）
**验收**：未声明能力的插件 resolve / 调用积分端口被拒且留审计；canary token 探针覆盖新 Token；`catalog-parity` 与扩展点 parity 测试全绿

### M4 商城框架插件（第三方 ZIP）｜M

**目标**：把 M1–M3 的能力变成学生能用的商城。

- 插件脚手架 + manifest（§5.3）+ `storage/mall.html` 商城页挂 `student.view`
- 目录 / 详情 / 兑换 / 我的兑换 / 余额；刷新走轮询或插件 SSE
- 商品管理面（插件自有路由，`roles: ["teacher","administrator"]`）
- 打包、签名、ZIP 安装链路验证（`storage/` 前缀、`view` 路径、`engines.openlearn`）

**验收**：最小 PoC 先过——空插件只声明 `contributes["student.view"][*].view`，确认 iframe 在学生仪表盘可见、可 resize、能通过 `api.get` 拿到余额；再做完整商城

### M5 第一个可插拔内容：电子宠物｜M

- 注册宠物商品（饲料 / 玩具 / 进化道具）+ 履约器（发放进宠物背包）
- 宠物状态存插件私有表（`ctx.db.ensureTable`），实现 `onStudentDelete` / `onStudentExport`
- 宠物界面（可视沙箱 HTML，动效遵守 `prefers-reduced-motion`）

### M6 第二个内容：小游戏（验证可插拔性）｜S–M

- 同一套接口接入，**不改宿主一行代码**。若必须改宿主才能接入，说明 M2/M3 的接缝有漏，回头补接缝而不是给内容开特例

---

## 9. 测试矩阵

| 层         | 现有 / 新增                                                                                                                           | 关注点                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 服务单测   | `packages/core/di/__tests__/{credit-award,credit-redemption,reward-catalog,points-ledger}.test.ts` + 新增履约 / 目录写端口            | 幂等（含 key 冲突）、事务回滚、库存、限购、owner 隔离                  |
| 路由       | `server/__tests__/classroomflowserver-routes.test.ts`                                                                                 | 敏感端点均挂认证中间件；学生只能查 / 兑本人                            |
| 事件范围   | `server/__tests__/socket-event-scope.test.ts`                                                                                         | `reward.redeemed` / `reward.fulfilled` 只投本人 + 教师，其他学生收不到 |
| 迁移       | `server/__tests__/schema-golden.test.ts`、`migration-down-smoke.test.ts`                                                              | 改迁移后 `pnpm db:gen-golden`；DOWN 可回滚                             |
| 插件门禁   | canary token 探针（`server/__tests__/canary/*`）                                                                                      | 新 Token 可 resolve；无能力被拒                                        |
| 契约一致性 | `catalog-parity`、`scripts/__tests__/extension-points-parity.test.ts`、`packages/core/extension-registry/__tests__/alignment.test.ts` | 能力串 / 槽位 / Token 三处不漂移                                       |
| 插件包     | 第三方插件兼容性作业                                                                                                                  | 产物不得残留 `import`；`view` 路径存在                                 |

**门禁**（每期 PR 前，按 `AGENTS.md` 顺序）：`pnpm format:check` → `pnpm lint` → `node scripts/check-lint-budget.mjs` → `pnpm test`（全量走 `scripts/run-vitest.mjs` 的机器级锁，**不要**用 `pnpm vitest run` 绕过）→ 改文档则加 `bash scripts/build-docs.sh` 与 `bash audit-tools/run.sh`。

---

## 10. 风险与待确认

| #   | 风险 / 待确认                                      | 说明                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | **只消费积分流水的后果**                           | 点名金币（`student_rollcalls.reward_coins`）与课堂 quiz 积分不能进商城：学生在课堂被表扬拿到的「金币」花不掉，体验割裂。本规划按决策不动它们；将来若统一，需另开 Issue 走数据迁移，并处理 `src/store/pointsLedgerStore.ts:20-23` 已提示的重复提示问题                                                                                                                                                               |
| R2  | **商城余额按现状必然为 0（已实测，不是「可能」）** | 本地开发库（`packages/core/db/educational_os.db`，只读查询）`student_point_logs` 全部 8 行都是 `diligence`，**`reward_credit` 一行都没有**；而兑换与余额接口只认 `reward_credit`。教师端发的四个维度（G11）同样不落在 `reward_credit`。**这是 M1 的第一优先项，且必须先由产品定口径**：① 统一迁移到 `reward_credit`；② 商城按「全部维度汇总」计余额；③ 教师发分时显式选择「商城货币」维度。生产库的维度分布仍需另查 |
| R3  | 履约失败语义                                       | 虚拟物品履约失败是「重试到上限后转人工」还是「立即退款」需产品定；建议默认重试（可重试错误）→ 超限转 `failed` → 人工或退款                                                                                                                                                                                                                                                                                          |
| R4  | 教师上架权限                                       | 目录写目前 admin-only。插件自建商品是否允许教师在班级范围内上架，需产品定（涉及「班级商城」形态）                                                                                                                                                                                                                                                                                                                   |
| R5  | 履约在事务外                                       | 钱先扣、货后发，中间存在「已扣款未交付」窗口。必须靠履约表 + 补偿队列 + 退款兜底，并给学生明确的「待发放」状态展示                                                                                                                                                                                                                                                                                                  |
| R6  | 文档漂移，且「声明 ≠ 有渲染点」                    | 能力矩阵写 33 条（运行期实测 36）；槽位文档写 189（契约记 190）。**`audit-tools/extract_slots.py` 实测：声明 190、有渲染调用点 180、anchor 8、10 个声明了但没有渲染点**（含 `nav.item`、`global.setting`、`courseware.host`、`xuean.activity.type` 等）——**新增槽位必须同时加渲染调用点**，否则插件写了永远不显示                                                                                                   |
| R7  | 未实测                                             | 本规划基于静态代码调查 + 三次只读实测（能力清单条数、本地开发库维度分布、槽位审计脚本），**未运行测试、未启动服务**。动手前先跑一遍现有积分相关单测确认基线                                                                                                                                                                                                                                                         |
| R8  | 第三方插件路线的总成本                             | M3 是纯宿主工作量且不产出用户可见功能。若排期紧张，改走「内置插件」可跳过 M3 的大部分（inline 可直连积分服务、无沙箱实时限制），代价是与「独立第三方插件」决策不符                                                                                                                                                                                                                                                  |

---

## 11. 附：核查方式说明

- **亲自读源码核实**（本规划的关键结论）：迁移 057/058/059/060 与 `reward_catalog` 全列；`credit-award-service.ts` 来源白名单与 `plugin:<id>` 规则；`credit-redemption-service.ts` 默认维度与事务边界；`worker-manager.ts` 白名单与 `computeAllowedWorkerTokens`；`context-builder.ts` 无积分包装（`return raw`）；`service-host.ts` 账本闸门与审计；`sql-guard.ts` 黑名单；`execution-policy.ts` 强制 process；`event-routing.ts` 只有 `points.awarded`；`progress-event-policy.ts` 受控事件清单；`grading.ts` / `lesson-activities.ts` 绕过路径；`inline-db-guard.ts` 默认关闭；`http-router.ts` SSE；`manifest-schema.ts` `pluginDependencies`；`sandbox-view.md` 6 槽位白名单；`migrations/README.md` 迁移约定；`slots.json` 计数。
- **运行期确认**：`CAPABILITIES` 实际 36 条、无 `points*`。
- **来自子代理调查报告**（附 `file:line`，未逐条复核）：`RewardCatalogService` 各方法行号、`reward_redemptions` 索引细节、`pending_side_effects` 重试参数、插件网关限流 / 请求体 / 头白名单细节、`student-ui-policy` 功能 ID 清单、`product_feature_toggles` 读取链路、学生端视图树细节。
- **本次补充实测**（只读）：本地开发库 `student_point_logs` 维度分布（8 行全为 `diligence`、无 `reward_credit`、无负 delta；`reward_catalog` 2 行；`reward_redemptions` 2 行且状态全为 `completed`）；`audit-tools/extract_slots.py` 槽位基线（声明 190 / 有渲染点 180 / anchor 8 / 声明未渲染 10）。
- **未做**：未运行 `pnpm test`、未启动服务、未查生产库 `dimension_id` 分布、未验证 ZIP 打包与安装链路。
