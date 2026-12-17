# Schema 漂移报告（多余表）

> 本文件由 `pnpm db:schema-drift` 生成，请勿手工编辑。
>
> 口径：对比**真实库**与 `migrations/schema-golden.json`（空库跑完全部迁移的结构）。
> 只报告「库里有、金样没有」的表 —— 缺表/缺列由启动期 `assertSchemaMatchesGolden` 直接拒绝服务。
> **不阻断启动**：插件运行时自建表、扩展期过渡表都合法存在，这里只要求它们可见。

## 数据源

- 数据库：`packages/core/db/educational_os.db`（只读打开）
- 金样表数：119
- 实际表数：119
- 多余表数：0（历史遗留候选 0 / 插件私有 0）

## 多余表清单

无。实际库结构与金样完全一致（或仅多出 `_` 前缀的内部台账表）。

## 复核命令

```bash
pnpm db:schema-drift              # 默认读 packages/core/db/educational_os.db
pnpm db:schema-drift /path/to.db  # 指定库文件
pnpm db:gen-golden                # 改了 migrations/ 后重生成金样
```
