# 能力表外置评估（CapabilityGuard）

- **状态**：评估完成，未实施（P2-6）
- **关联**：`packages/core/capability/guard/capability-guard.ts`、`packages/core/capability/catalog.ts`、`server/security/route-scope.ts`
- **结论**：短期不迁移；先补齐「能力清单 → 角色」的可测试映射，再评估配置化。

---

## 1. 现状

`CapabilityGuard` 的能力来源有三层：

| 来源           | 位置                                                  | 特点                                  |
| -------------- | ----------------------------------------------------- | ------------------------------------- |
| actor 显式授权 | `actorCapabilities` Map + `grant/revokeAll`           | 运行时可变，插件/系统 actor 使用      |
| 角色回退       | `check()` 内硬编码 `teacherCaps` / `studentCaps` 数组 | 仅 `user:<id>:<role>` 形态生效        |
| 管理员直通     | `isAdmin` 判定                                        | 管理员跳过能力检查（ADR-002，已接受） |

硬编码部分集中在 `capability-guard.ts:82-132`，目前与 `CAP` 常量、路由 scope、ActionDescriptor 的 `capabilityRequired` 三处并行维护。

## 2. 外置的收益与风险

**收益**

- 角色能力变更不需要改内核代码，可通过配置/迁移审阅。
- 能力清单可生成文档（例如「teacher 拥有哪些 cap」），与授权矩阵交叉校验。
- 便于多环境差异（演示环境放宽、生产收紧），而不引入分支代码。

**风险**

- 能力表是安全边界：配置错误会把 `lesson:write` 误发给学生，回归成本高于普通开关。
- 现有测试大量依赖硬编码行为（`packages/core/capability/__tests__`、命令总线用例），迁移期需要双读对比。
- 插件 actor 的能力来自 `grant()`，外置只能覆盖「角色回退」部分，不能一把梭。

## 3. 兼容迁移步骤（建议）

1. **抽常量**：把 `teacherCaps` / `studentCaps` 移到 `packages/core/capability/` 下的独立模块（建议名 `role-capabilities`），行为不变，补快照测试。
2. **加读取入口**：`CapabilityGuard` 构造时接受 `roleCapabilities?: Record<string, string[]>`，默认使用上一步的常量；现有调用方零改动。
3. **配置源试点**：从数据库/JSON 读取覆盖值，启动时与内置常量做 diff，仅记录告警（不改变判定）。
4. **双读对比**：在测试环境同时用内置表与配置表判定，输出差异报告；连续两个版本无差异后切换为配置优先。
5. **收口**：配置表纳入迁移与备份；提供 `--check` 校验「配置中的 cap 必须存在于 `CAP` 常量」。
6. **回滚**：保留 `OPENLEARN_CAPABILITY_TABLE=builtin` 强制回退内置表。

## 4. 不在本阶段实施的原因

- 当前没有「按校/按环境调整角色能力」的真实需求，收益主要是可维护性。
- 能力表与管理员直通（ADR-002）耦合：ADR-002 已于 2026-12-18 接受「保留直通 + 补事件表审计」，角色能力外置可以按此口径推进；但仍需与 `isAdmin` 直通分支保持同一语义，不要顺手改动审批行为。
- 迁移需要覆盖命令总线、路由 scope、插件 actor 三条路径，单独立项更稳妥。

## 5. 验收口径（未来实施时）

- 内置表与配置表判定结果一致（除显式覆盖项）。
- 配置中不存在 `CAP` 之外的字符串。
- 回退开关可用，回退后行为与当前版本完全一致。
- 授权矩阵生成器能列出「角色 → 能力」映射并与代码一致。
