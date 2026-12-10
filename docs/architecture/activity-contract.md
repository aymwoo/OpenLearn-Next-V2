# Activity Contract（活动契约）

> 📌 **本文为唯一真源**：`packages/core/activity-contract/` 只允许放类型与纯函数，禁止 import
> `server/` 或 `packages/core/` 下的运行时模块，避免在 kernel / plugin-host / activity-ecosystem
> 之间形成环。

## 1. 为什么单独成包

平台同时存在四套活动体系：provider 活动、学案活动（xuean）、lesson-engine 活动与课堂旧互动
（classroom-legacy）。它们各有自己的存储表与路由，但「活动」的对外身份、角色、运行状态必须
统一，否则前端、插件与统计口径会各说各话。`activity-contract` 就是这层共享词汇表。

## 2. ID 命名空间

`ActivityKind` 固定为 `provider` / `xuean` / `lesson-engine` / `classroom-legacy`；
`ActivityId` 是模板字符串类型 `` `${ActivityKind}:${string}` ``：

- `provider:official_quiz` —— provider 定义 ID；
- `xuean:type:reading` —— 学案**类型**定义；未来的行实例使用 `xuean:<uuid>`；
- `classroom-legacy:exit-ticket` —— 课堂旧互动定义。

`makeActivityId()` / `parseActivityId()` / `isActivityId()` 是唯一的拼装与校验入口。路由层
（如 lesson-activities 的旧别名）遇到不带命名空间的历史 ID 时，需先判断再补全，不能自行
拼接字符串。

## 3. 定义与运行分离

- **定义**：`ActivityDescriptorBase`，携带 `kind` / `activityId` / `title` / `category` /
  `roles` / `capabilities` / `deprecated` 等只读元数据。
- **运行**：`ActivityRunRef`，以 `runId` 为主键，记录 `activityId`、`lessonId`、`classId`、
  `state` 与起止时间。

`ActivityRunState` 为 `created` / `running` / `paused` / `interrupted` / `finished` /
`failed` / `cancelled`。其中 `interrupted` 是**终态**：服务重启后未能恢复的运行会被标记为
`interrupted`，既不能恢复也不能结束（生命周期接口会返回 409），避免把「假运行」继续投给课堂。

providers 已实现统一生命周期 `ActivityLifecycle`；其余体系按需适配。

## 4. 内置定义

`packages/core/activity-contract/builtins.ts` 收敛了两份原先散落在路由里的清单：

- `XUEAN_ACTIVITY_TYPES`：学案活动类型白名单（reading / submission / quiz / survey /
  discussion / courseware / scratch / form / other）；
- `CLASSROOM_LEGACY_ACTIVITIES`：极速投票、抢答器、听懂了反馈、结课通票。

它们供 `/api/lesson-activities/*` 的入参校验与 `IExtensionCatalog.listActivities()` 的目录发现
共用，新增类型必须同时更新这里与对应表结构。

### 4.1 学案内置活动模块

教师端「新增活动」按以下内置类型渲染专属配置，配置写入 `lesson_activities.config_json`：

| 类型         | 教师配置                                   | 学生端交互                                   |
| ------------ | ------------------------------------------ | -------------------------------------------- |
| `reading`    | 阅读正文、外部链接                         | 阅读材料，点击「标记为已读」回写 `submitted` |
| `submission` | 练习要求、允许文字 / 链接                  | 文字作答或提交作品链接，可更新提交           |
| `quiz`       | 引用现有试卷（`assessmentId` / `classId`） | 复用 `AssessmentRunner` 作答                 |
| `survey`     | 单选 / 多选 / 填空题与选项、必答开关       | 提交结构化答案                               |
| `form`       | 文本 / 数字 / 下拉 / 勾选字段、必填开关    | 按字段填写并提交                             |
| `discussion` | 讨论话题、是否允许回复                     | 发帖 / 回复，帖子存入 `lesson_discussions`   |

除 `quiz`（复用试卷布置）外，学生端答案统一写入 `activity_progress.submission_json`：

```json
{ "type": "text", "content": "{\"answers\":{\"q1\":\"A\"}}" }
```

`survey` / `form` 的 `content` 是 JSON 字符串，`answers` 的键为题目或字段 `id`；教师端进度
面板与批阅接口无需感知类型差异。

第三方插件仍通过 `xuean.activity.type` / `.editor` / `.student` 扩展新类型；类型 id 必须使用
`<manifest.id>:` 命名空间，不能覆盖内置类型。完整的活动数据模型、教师 / 学生端行为与接口见
[Xuean Activities](xuean-activities.md)。

## 5. 消费方

- HTTP：`GET /api/activity-providers`、`POST /api/activity-providers/:providerId/runs`、
  `GET /api/activity-runs`、`POST /api/activity-runs/:runId/{pause,resume,finish}`
  与 `/api/lesson-activities/*`（旧 `/api/activities*` 为 307 兼容别名）。
- 事件：完成事实经 `packages/core/events/` 的 `publishActivityCompleted()` 统一出口发出，
  详见 [CommandBus & EventBus](command-event-bus.md)。
- 目录：`IExtensionCatalog`（只读）聚合 slot、活动定义、hooks 与弃用元数据。

## 6. 课堂活动运行桥接（Issue IL1C2T · 阶段 1）

学案活动是课节内异步、自定进度的；大屏互动是教师即时发起、秒级广播的。二者原先没有
运行态桥接。阶段 1 只为 `survey` 打通一条最小链路，**不新建统一作答表**：

```
教师 Cockpit ──POST /api/classroom/sessions/:lessonId/activity-runs──> ActivityRunService
                                                                        │ 写 activity_runs
学生浮层 <── classroom:activity_run_started ── emitClassroomEvent ──────┘
   │ POST /api/lesson-activities/:id/progress（附 runId，仍写 activity_progress）
   └──> activity.completed? 否 —— 只发 classroom.activity_run_changed（不带学生身份）
大屏 <── GET /api/classroom/stage/:lessonId/data（activeActivityRun 聚合）+ socket 事件回拉
```

口径与约束：

- **运行实例**：`ActivityRunService.startForActivity()` 复用 `activity_runs`，`activity_id` 为
  `xuean:<lessonActivityId>`，`provider_id` 记 `classroom-interaction`；不调用 provider registry。
  同一课节只保留一次运行，重复发起会先结束旧实例（事件 `activity.completed` 的 raw 标注
  `reason: superseded`）。
- **限时**：`payload_json.durationSeconds`（30–3600 秒，可为空 = 手动结束）。过期在服务端
  读取与提交校验时判定，不引入后台定时器。
- **提交校验**：只有显式带 `runId` 的提交才校验运行窗口；不带 `runId` 的异步学案路径行为不变。
  运行中 → 校验活动归属、班级成员与是否过期；结束后提交返回 409。
- **聚合**：只统计 `last_activity_at >= run.started_at` 的提交（运行前的历史提交不计入）。
  选择题输出选项分布，文本题只输出作答份数 —— 原文需教师精选上屏（阶段 2），不进入大屏。
- **脱敏**：学生会话快照只含运行定位信息（`runId` / `activityId` / 标题 / 截止时间），
  聚合明细仅教师端与大屏公开接口返回；`classroom.activity_run_changed` 事件不带学生身份与答案。
- **接口**：`POST /api/classroom/sessions/:lessonId/activity-runs`、
  `POST /api/classroom/sessions/:lessonId/activity-runs/:runId/finish`；大屏与教师端通过
  `activeActivityRun` 字段读取聚合视图。阶段 2 起再把发起/参与/聚合协议抽成统一互动协议并
  向插件槽位开放。

## 7. 统一互动协议与插件槽位（Issue IL1C2T · 阶段 2）

阶段 1 的桥接逻辑写死在 route 里，只认 `survey`。阶段 2 把它抽成**协议 + 处理器注册表**，
让「新增一种活动」不再改路由、不再改大屏组件。

```
server/services/classroom-activity/
├── types.ts     # ActivityRunRow / ActivityBlock / ActivityAggregate / ClassroomActivityHandler + 注册表
├── text.ts      # 中文分词词云、精选文本去标识
└── handlers.ts  # survey / discussion / form / assessment / xuean:generic 内置处理器
server/services/classroom-activity-runs.ts   # 门面：id 归一、聚合分发、视图、catalog、runId 校验
```

**处理器契约**（服务端不认识具体活动，只认这四个动作）：

```ts
interface ClassroomActivityHandler {
  type: string; // 'survey' | 'discussion' | 'form' | 'assessment' | 插件自定义
  label: { zh: string; en: string };
  runnable: boolean; // false = 只能出现在清单里，不能从课堂发起
  listAvailable?(db, { lessonId }): ClassroomActivityOption[];
  validateStart?(db, { lessonId, classId, localId, body }): { ok: true } | { ok: false; status; error };
  aggregate(db, run): ActivityAggregate;
  curate?(db, run, { postId }): { ok: true; item } | { ok: false; status; error };
}
```

**统一渲染块**：大屏与学生端只认 `blocks`，不再按活动类型写专用卡片。

| `kind`         | 语义                          | 典型来源                               |
| -------------- | ----------------------------- | -------------------------------------- |
| `distribution` | 选项分布（含 `share` 百分比） | survey 单选/多选、form select/checkbox |
| `count`        | 单一计数（份数、条数）        | survey 文本题、form 文本题             |
| `words`        | 词云（去停用词，2–4 字滑窗）  | discussion 正文                        |
| `curated`      | 教师精选条目                  | discussion + `curate`                  |
| `score`        | 分数五段分布 + 均值/最高      | assessment                             |
| `accuracy`     | 正确率条                      | 白板随堂测、assessment 逐题            |
| `hint`         | 空态提示（无作答/无题目）     | 所有类型兜底                           |

**运行标识**：`normalizeActivityId()` 是唯一入口，接受 `xuean:<lessonActivityId>` 与
`assessment:<assessmentId>`；不带前缀的裸 id 按 `xuean` 处理（阶段 1 兼容）。处理器解析按
**学案活动自身的 `type`** 进行，未知类型回退 `xuean:generic`（`runnable: false`）。

**新增活动（含插件）**：在服务端注册一个处理器即可复用 Cockpit 发起面板、大屏通用卡片与
学生浮层的活动槽位；前端只需保证浮层能渲染对应作答表单。插件侧已有的贡献点保持原语义：
`classroom.quick_activity`（快捷互动入口）、`stage.display.card/overlay/action`（大屏卡片）、
`xuean.activity.type/editor/student/teacher`（学案活动类型与编辑器）。处理器注册不引入新的
权限体系 —— 发起仍受 `authorizeClassroomControl()` 约束，作答仍走各活动既有 API。

**精选上屏**：讨论正文默认不上大屏。教师 `POST .../activity-runs/:runId/curate` 传 `postId`，
服务端读取原帖、去链接/折叠空白/截断 160 字后写入 `payload_json.curated`（上限 12 条），
并发布 `classroom.activity_curated` 审计事件 —— 载荷只记 `runId` / `postId` / `actorId`，
**不记正文**。

## 8. 收敛：全类型清单、真实可用性与重连（Issue IL1C2T · 阶段 3）

**清单**：`GET /api/classroom/sessions/:lessonId/activity-catalog` 返回 `activities`（学案问卷/
讨论/填表 + 已发布测评，由各处理器 `listAvailable` 汇总）与 `quickInteractions`（课堂快捷互动：
投票/抢答/签到/抽问，沿用原面板，不新增第二套发起路径）。Cockpit 只渲染清单，不在前端写死类型。

**随堂测实时聚合**：白板随堂测没有 `activity_runs` 行，`buildLessonQuizLiveView()` 按「最近
120 分钟内仍有提交的元素」聚合 `answered` / `participants` / `correct` / `rate`，随
`GET /api/classroom/stage/:lessonId/data` 的 `whiteboardQuiz` 一起下发；`whiteboard-quiz-answered`
事件触发大屏重取。

**不再伪发 `activity.started`**：`BaseActivityProvider.start()` 在 backing command 未注册时
（真实 CommandBus 抛 `No handler registered for command`）改为发布 `activity.unavailable`、
状态不进 `running`，并记录 `unavailableReason`。`/api/activity-providers` 对每个条目返回
`available` 与 `unavailableReason`（声明式 `descriptor.available === false` 或
`commandBus.hasHandler(commandType) === false` 都算不可用）——「目录里有、点了没反应」的空壳
provider 因此可被前端识别，不再以假启动污染审计。

**实时可靠性**：Socket.IO 承载秒级更新，`useStageDisplayFeed` 保留 4s 对账轮询兜底；活动视图
带 `revision`（聚合指纹），前端据此去重渲染，断线重连后一次轮询即可补齐状态。服务端新增
`leave-room`（与 `join-room` 共用 `canJoinRoom` 判定，拒绝退出 `whiteboard-broadcast`），
教师切换班级时前端「先退旧、再进新」，房间不再累积。

**权限与审计**：发起/结束/精选一律经 `authorizeClassroomControl()`；学生访问清单返回 401/403，
跨课节操作他人 `runId` 返回 403。关键动作落 `events`：`classroom.activity_run_started` /
`activity_run_changed` / `activity_run_finished` / `activity_curated`（后者只记定位与操作人）。
