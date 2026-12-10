# ext-mini-game · 闪点小游戏（第三方 ZIP 插件）

Issue IL1B7P 的 M6：用**第二个内容**验证可插拔性——和 ext-pet 走完全相同的接缝，宿主**零改动**。

## 依赖

`pluginDependencies: ["ext-points-mall"]`，未装商城时激活被拒。

## 它做什么

- 注册 1 个自有商品：游戏券（15 积分，`fulfillmentKind = game-item`）。
- 注册 `game-item` 履约器：商城兑换成功后把券放进背包；退款回收。
- 私有表：`game_profile`（个人最佳 / 局数）、`game_inventory`（券数），均带 `ctx.db.table()` 前缀。
- HTTP：`GET /game`（成绩 + 券数 + 商品元数据）、`POST /play`（结算一局，扣 1 张券，score 0..300 整数）。
- 学生视图 `storage/game.html`（`student.view`）：10 秒点击「亮起的格子」，计分、结算、显示最佳；`prefers-reduced-motion: reduce` 时关闭格子弹出动画。
- `onStudentExport` / `onStudentDelete`。

## 边界

- 小游戏判定在浏览器，服务端只挡明显异常分值（0..300），不做权威反作弊；
- 不读写 `reward_*` / `student_point_logs`；券的发放与扣减全部经宿主端口；
- 卸载保留商品，私有表按 `dataPolicy` 处理。

## 构建与测试

```bash
pnpm build:mini-game                                  # → assets/ext-mini-game-0.1.0.zip
unzip -l assets/ext-mini-game-0.1.0.zip               # 必须含 storage/game.html
pnpm exec vitest run server/__tests__/ext-mini-game-plugin.test.ts
```
