# 白板拆分设计（P3-8）

> 状态：设计稿，P3 阶段不实施。白板是课堂主链路，拆分必须独立排期并配 E2E 回归。
> 现状规模：`src/features/whiteboard/` 约 6.4k 行，入口 `InteractiveWhiteboard.tsx`。

## 1. 现状模块

| 模块         | 位置                                                                                      | 职责                                                 |
| ------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 入口 / 编排  | `InteractiveWhiteboard.tsx`                                                               | 画布、页面、元素、选中态、工具栏、快捷键、同步的总装 |
| 画布对象模型 | `core/view-model.ts`、`core/element-history.ts`、`core/text-object.ts`                    | 元素数据结构、撤销重做、文本对象                     |
| 页面与分页   | `hooks/useWhiteboardPages.ts`、`page-bar-portal.tsx`、`components/WhiteboardPageBar.tsx`  | 页码、增删页、环节绑定                               |
| 工具栏       | `components/WhiteboardToolbar.tsx`                                                        | 工具切换、属性入口、只读锁                           |
| 属性面板     | `properties/*`、`components/WhiteboardPropertiesSidebar.tsx`                              | 元素属性编辑、插件属性编辑器                         |
| 同步         | `hooks/useLessonWhiteboardWrites.ts`、`useRemoteTilingLayout.ts`、`useAutoTilingState.ts` | 本地写入、远端布局、平铺协议                         |
| 自动保存     | `services/whiteboard-autosave-manager.ts`、`useWhiteboardAutoSave.ts`                     | 防抖保存、冲突处理                                   |
| 全屏 / 展台  | `fullscreen/*`、`hooks/useFullscreenPresenter.ts`                                         | 全屏渲染、演示者控制                                 |
| 事件槽       | `events/*`                                                                                | 插件事件面板、HTML applet 事件                       |
| 课件         | `courseware/*`                                                                            | 课件 iframe 限流与来源注册                           |

## 2. 目标拆分

```text
whiteboard/
├── canvas/        # 画布渲染、坐标、元素命中、缩放
├── tools/         # 工具栏、工具状态、快捷键
├── pages/         # 页面模型、分页、环节绑定
├── sync/          # 本地写入、远端布局、平铺、冲突
├── history/       # 撤销重做、元素历史
├── present/       # 全屏、展台、演示者
└── extensions/    # 事件槽、属性编辑器、课件
```

拆分原则：

1. **状态边界优先于文件边界**：先拆 state owner，再搬文件；
2. 画布只依赖 `view-model`，不直接读 socket / AppData；
3. `sync` 是唯一允许发请求与订阅 socket 的模块；
4. 工具栏、属性面板通过命令接口操作画布，不直接改元素数组；
5. 插件扩展点（事件槽、属性编辑器）保持现有 props/契约不变。

## 3. 迁移顺序

| 步骤 | 内容                                     | 风险                   |
| ---- | ---------------------------------------- | ---------------------- |
| 1    | 抽出 `view-model` 选择器与纯函数，补单测 | 低                     |
| 2    | 抽出 `history`（撤销重做）独立 Hook      | 中：与自动保存时序耦合 |
| 3    | 抽出 `pages`（页码/增删/环节绑定）       | 中：分页与元素归属     |
| 4    | 抽出 `tools`（工具栏/快捷键/只读锁）     | 低                     |
| 5    | 抽出 `sync`（本地写入/远端布局/平铺）    | 高：多人协作与回放     |
| 6    | 抽出 `present`（全屏/展台）              | 中：独立窗口与事件     |
| 7    | 最后拆 `extensions`，保持插件契约        | 中：第三方插件兼容     |

每一步保持 `InteractiveWhiteboard` 作为兼容入口，内部改为组合新模块；不一次性重写。

## 4. 高风险点

| 风险               | 说明                                | 缓解                                                  |
| ------------------ | ----------------------------------- | ----------------------------------------------------- |
| 元素写入竞态       | 本地乐观更新与远端广播互相覆盖      | 保留现有 `pollSeq` / 版本号守卫；先补同步测试         |
| 自动保存与撤销重做 | 撤销后自动保存可能把旧状态写回      | 历史栈与保存队列共用序号；保存前比对 revision         |
| 分页与环节绑定     | 删除页/切环节导致元素丢失           | 先补 `whiteboard-delete-segment-page` 类测试          |
| 只读锁             | 学生端只读与教师广播不一致          | 只读判定集中在 `tools`，所有写入口统一检查            |
| 全屏/展台独立窗口  | 事件订阅与主窗口不同步              | 复用 `useStageDisplayFeed` 的 `onSocketInstance` 模式 |
| 插件属性编辑器     | 拆分后 props 变化导致第三方插件失效 | 扩展点契约冻结，补契约测试                            |

## 5. 回归清单

拆分每个步骤至少跑：

- `src/features/whiteboard/__tests__/whiteboard-*.test.ts(x)` 全量；
- `whiteboard-canvas-interaction`、`whiteboard-drag-flicker`、`whiteboard-element-history`；
- `whiteboard-pagebar-and-overlays`、`whiteboard-delete-segment-page`、`whiteboard-pages-readonly`；
- `whiteboard-fullscreen-sync`、`presentation-mount-stability`；
- `whiteboard-autosave`、`useRemoteTilingLayout`、`useAutoTilingState-broadcast`；
- E2E：`classroom-teacher-cockpit.spec.ts`、`classroom-golden-journey.spec.ts`、`realtime-sync.spec.ts`。

## 6. 不在本阶段做的事

- 不重写画布渲染引擎；
- 不改 socket 协议与元素数据格式；
- 不改插件扩展点契约；
- 不调整 UI 布局与交互。
