# Answer 扩展：插件题型与沙箱渲染（阶段 5）

> 适用版本：统一答题通道阶段 5 起。所有入口受 `answerChannel.plugins` 开关控制，
> 默认关闭时相关路由返回 404，既有答题通道行为不变。

## 1. 能力串

| 能力                   | 用途                                             | 获取方式                                                |
| ---------------------- | ------------------------------------------------ | ------------------------------------------------------- |
| `answer:type:register` | 通过内核命令 `answer.type.register` 注册插件题型 | 在 manifest `capabilitiesProposed` 声明，并由管理员授予 |

未授予该能力的插件 actor 调用命令会被内核默认拒绝（403 `COMMAND_CAPABILITY_DENIED`）。

## 2. 注册命令

命令：`answer.type.register`（`exposeToAgent: false`）

```jsonc
{
  "type": "plugin:my-plugin:single_choice", // 必须以调用插件的 manifest id 为前缀
  "version": 1,
  "title": "单选（插件）",
  "teacherConfigSchema": { "type": "object", "properties": { "question": { "type": "string" } } },
  "studentRendererUrl": "/plugin-renderers/my-plugin/index.html",
  "items": [
    {
      "itemKey": "q1",
      "type": "choice",
      "payload": { "choices": ["A", "B"] },
      "answerKey": "A", // 仅落 answer_items.answer_key_json，永不进入任何 DTO
      "maxScore": 10,
    },
  ],
  "grading": { "mode": "exact" }, // exact | manual
}
```

校验口径：

- `type` 必须是 `plugin:<manifestId>:<localType>`，且与调用插件一致；
- `teacherConfigSchema` 必须是可编译的 JSON Schema 结构（宿主保守校验，未引入 ajv）；
- 题目 1–32 道、`itemKey` 唯一且 ≤64 字符、`maxScore` 在 0–1000；
- 整个声明 ≤256KB；`studentRendererUrl` 只能是站内相对路径（`/` 开头，不以 `//` 开头）；
- 重复注册返回 409 `TYPE_EXISTS`。

## 3. 边界

- 插件拿不到 DB 句柄、答案键与他人身份；`grade()` 是插件参与判分的唯一入口，分数由宿主落库；
- `aggregate()` 只收到去标识行（无 `studentId` / `anon_key`）；
- 注册结果与活动创建均写安全审计（`answer.type.register` / `answer.activity.plugin.create`）。

## 4. 学生端沙箱

`AnswerHost` 对 `plugin:<manifestId>:<type>` 渲染：

```html
<iframe sandbox="allow-scripts" src="/plugin-renderers/..."></iframe>
```

- **不给** `allow-same-origin`：插件拿不到宿主 DOM / localStorage / cookie；
- 父页面只接受来自该 iframe 的消息：`{ type: 'answer:ready' }` 与 `{ type: 'answer:submit', itemKey, value }`；
- 其它消息（包括要求读答案、读他人身份）一律丢弃；
- 初始化消息 `answer:init` 只含活动 id / title / status / 非答案 config。

## 5. 教师配置端

- `GET /api/answer-renderers`：教师 / 管理员拿到 `teacherConfigSchema`，学生只拿 `type` 与 `studentRendererUrl`；
- `POST /api/answer-activities/plugin`：按已注册题型创建活动（`lessonId` 必填，教师需具备该课节 staff 权限）；
- `POST /api/answer-activities/:id/sessions`：学生开卷；
- `POST /api/answer-sessions/:id/submit`：学生交卷（仅本人；逐题走插件 `grade()`）。

以上三个写接口只接受 `plugin_id` 非空的活动，既有六条通道仍走旧写路径。

## 6. 退役清单

| 对象                                                | 处置     | 开关 / 下线条件                                                                                          |
| --------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| 课堂投票 / 通票 / 随堂测的直发 `emitClassroomEvent` | **保留** | 大屏 `useStageDisplayFeed` 仍消费旧事件；`answerChannel.events=unified` 灰度一个版本且旧订阅量归零后删除 |
| `classroom:quick_poll_*` 旧事件名                   | **保留** | 同上                                                                                                     |
| 旧 `exit-ticket-summary` 前端分支                   | **保留** | `answerChannel.read=unified` 且镜像连续一致后才可作为 fallback 删除                                      |
| 旧随堂测浮层（`QuizFullscreenView` 旧 UI）          | **保留** | `VITE_ANSWER_HOST=0` 或 `answerChannel.read=legacy` 时仍走旧 UI；全量观察一个版本后删除                  |
| `answer.progress_updated` 插件进度订阅与合并        | **不动** | 本阶段不切换，后续单独评估                                                                               |

## 7. 已知限制

1. **匿名测评投影会话**：`proj:assessment:<attemptId>` 仅对 staff 开放；匿名学生本人查询需要额外的匿名令牌校验，列入后续。
2. **课件 `:global`**：只有 `courseware.uploader_id` 对应的教师可读；其他教师维持 fail-closed 403。
3. **学案活动**：仍按 `source_id=<activityId>#<runId>` 定位，统计按 activity 聚合、不按 run 拆分；不做 authoritative 双写。
4. **投影状态**：`status` / `reveal_policy` 仍在读时同步，未改为事件主动同步。
