# P3 前端数据流改造基线（课堂页请求数）

> 采集时间：2026-12-17
> 代码版本：P3 改造前为 `5500b97`，改造后为当前工作区
> 采集方式：Playwright `page.on('request')` 统计 `/api/` 的 XHR/fetch；课堂页进入授课视图并稳定 3 秒后开始计数 60 秒。

## 1. 改造前基线（按代码静态推导）

课堂页同时运行两套轮询：

| 来源                                   | 请求构成                                                                    | 每分钟 |
| -------------------------------------- | --------------------------------------------------------------------------- | ------ |
| `ClassroomInteractiveCockpit` 3 秒轮询 | `GET /api/classroom/sessions/:id` + `GET /api/classroom/stage/:id/data`     | 40     |
| `useAppPolling` 2 秒轮询（教师）       | lessons / commands / schedules / classes / students / labs / vfs / elements | 240    |
| `useAppPolling` 2 秒轮询（管理员追加） | events / approvals / processes                                              | +90    |

因此改造前课堂页**每分钟至少** 280 次（教师）、370 次（管理员）API 请求，不含
`LiveClassroomView` 内部的名册统计、互助评价等独立定时器。这也是「每客户端
2 秒全量轮询」的主要成本来源。

## 2. 改造后基线（按代码静态推导）

| 来源                                               | 请求构成                                  | 每分钟 |
| -------------------------------------------------- | ----------------------------------------- | ------ |
| `useClassroomSessionSnapshot` 事件驱动 + 15 秒兜底 | sessions + stage/data                     | 8      |
| 课节域轮询 5 秒                                    | lessons / commands / schedules / elements | 48     |
| 名册域轮询 10 秒                                   | classes / students / labs / vfs           | 24     |
| 管理域                                             | 课堂页停拉                                | 0      |

合计约 **80 次/分钟**，相对改造前下降约 71%（教师）/ 78%（管理员）。
课堂页其余组件（名册统计、互助评价、展台）保留自己的低频对账，未纳入本次改动。

## 3. 实测记录

| 场景             | 60 秒 API 请求数 | 预算 | 结果 |
| ---------------- | ---------------- | ---- | ---- |
| 事件驱动（默认） | **117**          | 150  | 通过 |

实测环境：本机 `pnpm dev`（PORT=9108）、系统 Chrome、教师账号进入授课视图，稳定 3 秒后统计 60 秒。
117 次中包含课堂页其它组件的低频对账（名册统计、互助评价等），因此高于第 2 节的
纯轮询理论值 80。相对改造前教师基线 ≥280 次/分钟下降约 **58%**，满足 P3「≥50%」验收线。

预算用例会在超出 150 时失败，并打印完整的请求 URL 清单，便于定位是哪条轮询回退。

## 4. p95 采集口径

服务端请求耗时以 `server/middleware/request-observability.ts` 与 `/metrics` 为准：

1. 以同一课堂页、同一教师账号连续运行 10 分钟；
2. 从 `requestObservability` 日志按 `route=/api/classroom/*` 聚合 p50/p95；
3. 改造前后各取一次，p95 允许持平，不应上升超过 10%。

本次只做本地功能与请求数验证，未采集生产 p95；上线前应在目标环境补一次。

## 5. P3-4 事件评估结论

- `pacing`：已有 `classroom:pacing_updated` socket 事件，驾驶舱直接订阅，**不新增事件**。
- `onlineCount`：没有专用事件，只有 `classroom:checkin_submitted` 等间接信号，**保留 15 秒兜底**；
  不为此扩展 socket 协议（计划 §5「不改 socket 协议」）。

## 6. 回退开关

- 课堂页：`?classroomPolling=legacy` 恢复 3 秒全量轮询（`ClassroomInteractiveCockpit`）。
- 全局分域轮询：`useAppPolling` 在不传 `activeTab` 时保持旧的全量 2 秒行为。
