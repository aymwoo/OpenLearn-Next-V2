# ADR-002：管理员 AI 工具直通（高危命令免审批）

- **状态**：Accepted（2026-12-18）
- **决策**：保留「管理员通过 AI Agent 触发高危命令时免人工审批」这条路径，作为**已知风险**接受；不实施方案 B（一律审批）与方案 C（分级 `adminAutoApprove` 白名单）；接受的前置条件是补上「直通必须进事件表」的审计（见 §5）。
- **关联**：P2-5（授权口径收口）、`packages/core/kernel/index.ts` 命令拦截器、`packages/core/capability/guard/capability-guard.ts`
- **范围**：仅讨论「管理员通过 AI Agent 触发高危命令时跳过人工审批」这一条路径，不改变普通用户的审批流程。

---

## 1. 现状（代码事实）

命令总线拦截器（`packages/core/kernel/index.ts:436-516`）对每个已注册 ActionDescriptor 的命令执行两件事：

1. `action.capabilityRequired && !isAdmin` 时才检查能力表 —— 管理员跳过能力检查。
2. `action.isHighRisk && metadata.approved !== true` 时：
   - `isAdmin === true`：打印一行 `Bypassing human approval` 日志后**直接放行**；
   - 其他 actor：写入 `pending_commands`、发布 `approval.requested` 并拒绝本次执行。

管理员判定只接受用户形态 actor（`user:<id>:<role>` 且 role 为 administrator/admin）或历史固定 actor（`role:administrator` / `admin` / `usr_admin` / `admin-demo`）。插件 actor（`plugin:`）即使伪造 `metadata.approved` 也不能免审批。

## 2. 风险

| 风险                 | 说明                                                                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 提示注入直达高危操作 | 管理员让 AI 读取课件的不可信内容时，注入文本可诱导模型调用 `lesson.delete`、批量改成绩、插件安装等高危命令；免审批意味着没有第二个人工确认点。 |
| 审计强度不足         | 当前只写 `console.log`，不落 `events` 表、不产生待办记录；事后追溯只能靠日志留存策略。                                                         |
| 角色判定面扩大       | 固定 actor 白名单（`admin` / `usr_admin` / `admin-demo`）属于历史兼容；任何能自声明这些 actor 的内部调用点都继承直通能力。                     |
| 误操作不可逆         | 删除课堂会话、回滚插件、批量发布等命令没有软删除；免审批把「模型幻觉」直接变成数据损失。                                                       |

## 3. 可选方案

### 方案 A：保持直通，仅补审计（最小改动）

- 保留管理员免审批。
- 把 `Bypassing human approval` 从 `console.log` 改为 `eventBus.publish('approval.bypassed', …)`，payload 记录 `commandId / commandType / actorId`，由现有事件表持久化。
- 成本：低；风险：提示注入仍无人工闸门。

### 方案 B：高危命令一律审批，管理员可「一键批准」（推荐）

- 删除管理员直通分支；所有 `isHighRisk` 命令统一走 `pending_commands`。
- 管理端 AI 对话在收到 `approval.requested` 后展示确认卡片，管理员点击即写入 `metadata.approved=true` 重放（复用现有宿主审批路由）。
- 成本：中；需要前端交互与超时策略；收益：保留单一审批语义，审计天然完整。

### 方案 C：分级直通（allowlist）

- 为 ActionDescriptor 增加 `adminAutoApprove?: boolean`（默认 false），只对低风险、可逆命令显式开启。
- 高风险命令（删除、回滚、批量发布、插件装载）永不直通。
- 成本：中；需要逐条评估现有 descriptor 并补测试。

## 4. 决策结果（2026-12-18 维护者确认）

1. **接受「管理员 AI 高危命令免审批」作为已知风险继续保留**。理由：管理端 AI 工具直通是当前运维效率的实际依赖，提示注入的暴露面限定在已持有 administrator 会话的调用路径上，收紧为审批会让管理员日常操作退化为两次确认。
2. **不收紧，方案 B / C 暂不实施**。若后续出现可归因于直通的误操作或注入事件，再以新 ADR 重新评估（届时优先方案 C 的 allowlist 形态）。
3. **固定 actor 白名单（`admin` / `usr_admin` / `admin-demo`）保留**。它属于历史兼容面，收敛需要先枚举内部调用点，不在本次决策范围。
4. **接受的硬条件：直通必须落事件表**。当前 `packages/core/kernel/index.ts:492-496` 只打印 `console.log`，不写 `events`、不产生待办，事后无法量化直通次数与影响面 —— 这一项从「建议」升级为接受后的必做实施项，范围见 §5。

## 5. 接受后的实施范围（本次仅登记，未改代码）

| 位置                                                       | 需要做的事                                                                                                                               |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core/kernel/index.ts:492-496`                    | 管理员直通分支由 `console.log` 改为 `eventBus.publish({ type: 'approval.bypassed', … })`，payload 带 `commandId / commandType / actorId` |
| 事件类型登记                                               | 确认 `events` 表写入路径与既有事件命名一致（过去式），必要时补类型声明与查询侧枚举                                                       |
| `packages/core/kernel/__tests__/`                          | 补一条用例：管理员执行 `isHighRisk` 命令被放行，且 `approval.bypassed` 事件落库；插件 actor 伪造 approved 仍被拒                         |
| `docs/architecture/security-permissions.md` 等审批口径文档 | 若文档描述「直通无审计」，改为「直通写 `approval.bypassed`」                                                                             |

> 本 ADR 只更新了决策状态与实施范围，未修改任何代码。审计补强按上表单独排期。
