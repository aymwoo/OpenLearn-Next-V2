# 遗留表清单与处置结论（P5-7）

> 口径：只盘点**仍在 schema 里、但已无业务读写**的表。每张表必须有 owner、读写方与下线条件，
> 「说不清谁在用」本身就是结论 —— 意味着它不能删。
>
> 复核方式：`pnpm db:schema-drift` 输出多余表；本页清单再用下面的静态扫描确认读写方。
> 本页结论随迁移链变化，改表结构后请同步更新。

## 1. 判定方法

```bash
# 1) 真实库 vs 金样：库里有、迁移链没有的表（P5-6 报告）
pnpm db:schema-drift

# 2) 表在代码里是否还有 SQL 读写（排除注释与文档）
grep -rn "FROM <table>\|INTO <table>\|UPDATE <table>\|DELETE FROM <table>" server packages src --include=*.ts
```

「零命中」只说明**平台代码**不再读写；外部 BI / 运维脚本的只读依赖不在扫描范围内，
因此删除前仍要求一个发布周期的观察窗（见 §3）。

## 2. 清单

| 表                           | 来源                                              | 读 / 写方                     | owner              | 结论                                                                                                                                                                        |
| ---------------------------- | ------------------------------------------------- | ----------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mfe_remotes`                | `migrations/000_initial_schema.sql`               | 0 读 / 0 写（仅注释提及）     | 平台内核（已废弃） | **已死表**：MFE（Module Federation）边界在 v0.5.0 整体移除，`GET /api/mfe/remotes` 与缓存一并删除。保留一个发布周期作回滚缓冲，v0.9.0 起用新迁移 `DROP TABLE`。当前行数 0。 |
| `plugin_submissions_legacy`  | `migrations/005_assignment_hub.sql`（过渡名）     | —                             | 平台内核           | **不是现存表**：005 内先建该名再 `RENAME TO plugin_submissions`。列出仅为避免被反复误查，无需处置。                                                                         |
| `_class_passcode_encryption` | `migrations/023_encrypt_class_passcodes.sql`      | 迁移内写入回执，运行期 0 读写 | 平台内核           | **保留**：一次性数据迁移的回执标记（`id = 1` 幂等守卫），删除会让重跑逻辑失去依据。                                                                                         |
| `_lesson_think_cleanup`      | `migrations/029_clean_lesson_think_artifacts.sql` | 迁移内写入回执，运行期 0 读写 | 平台内核           | **保留**：同上。                                                                                                                                                            |
| `_academic_year_backfill`    | `migrations/030_backfill_academic_year.sql`       | 迁移内写入回执，运行期 0 读写 | 平台内核           | **保留**：同上。                                                                                                                                                            |

> `plugin_*` 私有表不在本清单范围：它们由插件自建，卸载后的残留由 `plugin_orphan_data` 登记表治理。

## 3. 下线流程（`mfe_remotes` 为模板）

1. **观察窗**：至少一个 minor 版本内 `pnpm db:schema-drift` 与生产慢查询/备份体积无异常增长；
2. **确认只读依赖**：与运维确认没有备份校验、报表脚本直接读该表；
3. **写迁移**：新增 `migrations/NNN_drop_<table>.sql`，`-- UP` 为 `DROP TABLE IF EXISTS <table>;`，
   `-- DOWN` 说明不可回滚（结构删除靠迁移前快照恢复）；
4. **重生成金样**：`pnpm db:gen-golden`，并确认 `server/__tests__/schema-golden.test.ts` 通过；
5. **复查报告**：`pnpm db:schema-drift` 确认该表已从「多余表」清单消失；
6. **更新本页**：把该表从 §2 移到「已下线」并从结论列去掉待办。

## 4. 已下线

| 表        | 下线迁移 | 日期 |
| --------- | -------- | ---- |
| —（暂无） | —        | —    |
