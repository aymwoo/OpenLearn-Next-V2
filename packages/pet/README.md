# ext-pet · 电子宠物（第三方 ZIP 插件）

Issue IL1B7P 的 M5：积分商城的第一件**可插拔内容**。它不改宿主一行代码，只通过 M2/M3 的接缝接入：
商品注册 → 兑换 → 履约器发货 → 插件私有表 → 学生数据导出/删除。

## 依赖

`pluginDependencies: ["ext-points-mall"]`——必须先安装并激活商城插件，否则激活会被拒。

## 它做什么

- 激活时通过 `rewardCatalogAdmin` 注册 3 个自有商品（`source_plugin_id = ext-pet`，`fulfillmentKind = pet-item`）：
  宠物粮（10 积分）、逗猫棒（15）、进化石（80，每人限 3）。
- 通过 `rewardFulfillmentRegistry` 注册 `pet-item` 履约器：学生在商城兑换成功后，宿主异步调用它把道具放进背包；
  退款时回滚。
- 私有表（`ctx.db.ensureTable` + `ctx.db.table` 前缀）：
  - `pet_state`：学生、名字、等级、饥饿、心情、经验；
  - `pet_inventory`：学生 × 道具 × 数量。
- HTTP：`GET /pet`（状态 + 背包 + 商品元数据）、`POST /interact`（`feed` / `play` / `evolve`，消耗背包）。
- 学生视图 `storage/pet.html`（`student.view`）：状态条、背包、互动按钮；`prefers-reduced-motion: reduce` 时关闭弹跳动画。
- `onStudentExport` / `onStudentDelete`：随平台的「学生数据导出 / 删除」一起处理。

## 构建

```bash
pnpm build:pet        # → assets/ext-pet-0.1.0.zip 与 dist/plugins/
unzip -l assets/ext-pet-0.1.0.zip    # 必须看到 storage/pet.html
```

集成测试：`pnpm exec vitest run server/__tests__/ext-pet-plugin.test.ts`（依赖顺序、商品注册、兑换→履约→背包、互动消耗、导出/删除）。

## 边界

- 不直接读写 `reward_catalog` / `reward_redemptions`，也不碰 `student_point_logs`；
- 履约器 owner 由宿主注入为 `manifest.id`，插件不可自报；
- 卸载时商品保留（避免兑换记录孤儿化），私有表按 `dataPolicy` 处理。
