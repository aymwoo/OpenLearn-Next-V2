# ext-points-mall · 积分商城（第三方 ZIP 插件）

Issue IL1B7P 的 M4 交付物：把宿主已有的「积分钱包 + 奖励目录 + 履约」端口，变成一个学生真正能用的商城。
本目录是**第三方插件源码**（不是内置插件），构建产物是可直接上传安装的 ZIP。

## 它做什么

- **学生**（`student.view` 槽位，学生仪表盘「扩展应用视图」卡片）：
  - 选择自己所在的班级（班级列表来自宿主 `roster.listStudentClasses`，不是猜的）；
  - 查看 `reward_credit` 维度余额；
  - 浏览上架商品、兑换、查看「我的兑换」；
  - 15 秒轮询刷新（不依赖 SSE / WebSocket）。
- **教师 / 管理员**（仅 HTTP 路由，暂无管理页）：在插件名下创建与修改商品
  （`source_plugin_id` 由宿主强制注入，插件不能声明别人的商品）。

## 它不做什么

- 不直接读写任何 `reward_*` / `student_point_logs` 表；余额扣减、负流水、兑换记录仍由宿主
  `CreditRedemptionService` 的原子事务完成。
- 不接受客户端自报 `studentId`：身份一律取自会话（`req.actor.userId`）。
- 不注册履约器：商品交付走宿主 M2 的 `fulfillment_kind` → 履约注册表（内容插件在 M5 接入）。

## HTTP 面

路径前缀由宿主拼为 `/api/plugins/<安装 UUID>/...`，view 里的 `B.api.*` 会自动补前缀。

| 方法  | 路径           | 角色                      | 说明                                                       |
| ----- | -------------- | ------------------------- | ---------------------------------------------------------- |
| GET   | `/classes`     | student                   | 我的班级（id / name / 人数）                               |
| GET   | `/catalog`     | student / teacher / admin | 上架商品                                                   |
| GET   | `/balance`     | student                   | 余额，默认 `reward_credit`，可传 `classId` / `dimensionId` |
| POST  | `/redeem`      | student                   | 兑换；`idempotencyKey` 可选（服务端缺省生成）              |
| GET   | `/redemptions` | student                   | 我的兑换（按班级）                                         |
| POST  | `/items`       | teacher / administrator   | 创建商品（归属本插件）                                     |
| PATCH | `/items/:id`   | teacher / administrator   | 修改商品（仅限本插件自有）                                 |

## 能力声明

`manifest.json` 申请 `student-data:read` / `student-data:write` / `reward:manage`，
并显式声明 `@openlearn/core:IClassRosterService`、`ICreditRedemptionService`、
`IRewardCatalogService`、`IRewardCatalogAdminService` 四个 Token。
方法级闸门由宿主的 Security Barrier 执行（读余额/目录要 read，兑换/发放要 write，商品管理与履约注册要 `reward:manage`）。

## 教师管理页（`teacher.panel`）

插件同时声明 `teacher.panel → storage/admin.html`，教师/管理员在教师工作台打开「积分商城管理」即可：

- 列出**本插件自建**的商品（含已下架；清单来自插件私有表 `owned_items`，因为目录端口只能按 id 读、不能枚举）；
- 新建商品（id / 名称 / 价格 / 库存 / 每人限购）；
- 修改价格、库存、限购，或上架/下架（`POST /admin/items/:id/status`）。

对应路由（仅 `teacher` / `administrator`）：

| 方法 | 路径                      | 说明                                                                                  |
| ---- | ------------------------- | ------------------------------------------------------------------------------------- |
| GET  | `/admin/items`            | 本插件自有商品（含下架）                                                              |
| POST | `/admin/items/:id/update` | 更新（视图通道只能 `api.get/post`，故提供 POST 别名，与 `PATCH /items/:id` 同一逻辑） |
| POST | `/admin/items/:id/status` | 上/下架                                                                               |

学生访问这些路由会被宿主按角色策略拒绝（403）。

## 开发与构建

```bash
pnpm build:points-mall        # → assets/ext-points-mall-<version>.zip 与 dist/plugins/
unzip -l assets/ext-points-mall-0.1.0.zip   # 必须能看到 storage/mall.html
```

ZIP 只包含 `manifest.json` / `index.js` / `storage/mall.html`。`storage/` 前缀是安装端落盘的条件，
`view` 必须与 ZIP 条目逐字一致，否则宿主只会显示空白（且无报错）。

集成测试：`pnpm exec vitest run server/__tests__/ext-points-mall-plugin.test.ts`，
覆盖 ZIP 结构、真实安装激活、角色隔离、余额/兑换/幂等/我的兑换。

## 安装

Plugin Center → 上传 ZIP。第三方插件默认以 `process` 档隔离运行；`view` 页面基于
`/plugin-sandbox/view-bridge.js`，无需 `OPENLEARN_TRUSTED_INLINE_PLUGINS` 白名单。
