# AppDataContext 分域设计（P3-7）

> 状态：设计稿，P3 阶段不实施。实施需单独立项并补兼容层测试。
> 现状代码：`src/context/AppDataContext.tsx`（单一 value = 19 个域 Hook 的 ReturnType ∩ `AppExtras`）。

## 1. 问题

`AppDataValue` 把 19 个 Hook 的返回值与 App 局部 state 合并成一个对象，任何字段变化都会
让 `AppDataProvider` 的 `value` 变成新引用。当前所有 tab 都通过 `useAppData()` 读取整块
value，后果是：

- 课堂页 2 秒轮询刷新 lessons/students 时，管理页、课程页、班级页一起重渲染；
- 无法按域做 memo / selector，性能优化只能靠组件内部 `memo`；
- 字段归属不清晰，新增字段容易塞进 `AppExtras`，Context 持续膨胀。

P3 已先把「请求」按域拆开（`useLessonPolling` / `useRosterPolling` / `useAdminPolling`），
本文件设计下一步「状态」按域拆开，二者配套。

## 2. 目标形态

保留一个 `AppDataProvider`（避免 Provider 嵌套爆炸），但 value 拆成三个稳定子对象，
并额外提供 selector hook：

```text
AppDataProvider (value: AppDataValue)
├── ClassroomDataContext  value: ClassroomDataValue
├── LessonDataContext     value: LessonDataValue
└── AdminDataContext      value: AdminDataValue
```

- 子 Context 的 value 用 `useMemo` 按域依赖缓存；域内字段不变时引用不变。
- `useAppData()` 继续返回合并对象（兼容层），但内部改为读取三个子 Context 后拼装；
  新代码必须使用 `useClassroomData()` / `useLessonData()` / `useAdminData()`。
- 每个域再提供 `useXxxSelector(selector, equality?)`，只订阅需要的字段。

## 3. 字段归属

| 域             | 来源 Hook / state                                                                                                                                | 典型字段                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Classroom      | `useClassroomLive`、`useClassroomSlice` 中的实时态、`useStudentNotifications`、`useQuizGenerator`                                                | `onlineStudentIds`、`activeStudentLessons`、`liveClass*`、`students`（课堂只读视图）、`socketRef`、课堂互动弹窗状态 |
| Lesson         | `useLessonCrud`、`useLessonTimeline`、`useLessonFiltering`、`useCourseWizard`、`useResourceLibrary`、`useGradeExport`、`useClassBatchOperations` | `lessons`、`selectedLesson`、`elements`、`timelineSegments`、`activeSegmentId`、编辑器保存态、导出筛选              |
| Admin          | `usePluginManagement`、`useSystemData`、`useAgentChat`、`useSessionBootstrap` 中的账号态                                                         | `plugins`、`registeredCommands`、`events`、`approvals`、`processes`、`vfsNodes`、AI Provider、当前 session          |
| Shared / Shell | `useToast`、`useClassOps`、`useStudentOps`、`useLabAndSchedule`、`AppExtras` 的纯 UI 状态                                                        | `addToast`、班级/学生 CRUD、机房课表、导航折叠、右侧栏、弹窗开关                                                    |

归属原则：

1. **按写入方归属**，不按读取方。一个字段只允许一个域写入，其他域只读。
2. 跨域共享的只读派生值（如 `selectedLesson`）放 Lesson 域，课堂域通过参数接收，
   不复制一份。
3. 纯 UI 状态（折叠、Tab、弹窗）留在 Shell 域，不进入三个业务域，避免业务刷新带动 UI。

## 4. 迁移顺序

| 步骤 | 内容                                                                                         | 验收                           |
| ---- | -------------------------------------------------------------------------------------------- | ------------------------------ |
| 1    | 新增三个子 Context 与 selector hook，`AppDataProvider` 同时提供新旧 value                    | 旧 `useAppData()` 全部测试通过 |
| 2    | 课堂域消费方（`LiveClassroomView`、Cockpit、StageDisplay）改用 `useClassroomData` / selector | 课堂 E2E、单测通过             |
| 3    | 课程域消费方（`LessonEditorView`、`CourseManagement`、`LessonTimeline`）迁移                 | 编辑器保存、时间轴测试通过     |
| 4    | 管理域消费方（`AdminDirectoryView`、插件中心、系统监控）迁移                                 | 管理页功能不变                 |
| 5    | 删除 `useAppData()` 的合并实现，改为开发期告警 + 兼容 shim                                   | 全量 `pnpm test` 通过          |

每一步都是「新增 + 切换消费方」，不一次性改 Provider 结构，保证可回退。

## 5. 兼容层

- `useAppData()` 在迁移期返回合并对象（三个域 + Shell），行为与现在一致；
- 新增 `useOptionalAppData()` 的域版本（`useOptionalClassroomData()` 等），供独立单测
  无 Provider 场景使用；
- 兼容层只做「读取合并」，不承担写入；写入仍由 App 的 Hook 负责；
- 迁移完成后保留一个 minor 版本的弃用告警，再删除合并 value。

## 6. 风险与回滚

| 风险                              | 缓解                                            | 回滚                          |
| --------------------------------- | ----------------------------------------------- | ----------------------------- |
| 消费方仍读合并 value，拆分无收益  | 用 ESLint 限制新代码 `useAppData`，逐步迁移     | 保留合并 value                |
| 域归属判断错误导致重复写入        | 先做字段清单评审，按写入方归属                  | 单域回退到合并 value          |
| selector 比较函数写错导致不更新   | 默认 `Object.is`，复杂对象用现有 `contentEqual` | 去掉 selector，直接读域 value |
| Provider 嵌套导致测试需要多层包裹 | 只保留一个 Provider，内部嵌套子 Provider        | 回退 Provider 结构            |

## 7. 不在本阶段做的事

- 不拆分 `useAppComposer` 的 Hook 组合；
- 不重写白板（见 `whiteboard-split-plan.md`）；
- 不改任何后端接口与 socket 协议。
