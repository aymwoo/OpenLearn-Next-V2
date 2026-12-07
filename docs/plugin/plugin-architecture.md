# 插件宿主架构与沙箱隔离机制 (Plugin Architecture)

<!-- doc-version: sdk=3.8.0 -->

> **适用范围**：`@openlearn/plugin-sdk@3.8.0`

OpenLearn V2 的插件系统为全栈、可伸缩的微前端与 Worker 进程隔离架构。本文档详细解析插件宿主的物理结构、模块职责、沙箱机制、组件通信与服务代理模型。

> **术语澄清（Issue IL0WSX）**：此前的「多租户隔离」措辞不准确。本平台采用**一校一实例 / 一库**的单租户模型（见 [ADR-001](../architecture/adr-001-tenant-and-db-abstraction.md)），插件表中的隔离指的是**进程层（Process/Worker）、DOM 层（opaque-origin iframe）、RPC 层（ServiceHost 守卫）与数据库层（SQL-Guard + 插件私有表前缀）的故障与权限隔离**，不是数据多租户（不存在 `school_id` 横切列）。教师个人启用偏好（`plugin_user_scopes`，迁移 094）是**用户偏好投影**，不构成租户维度。

---

## 1. 架构总览与核心设计哲学

### 什么是插件宿主 (PluginHost)？

`PluginHost` 是 OpenLearn V2 智能教育操作系统的核心子系统之一。它负责插件的生命周期管理（安装、校验、激活、停用、卸载、热重载）、物理隔离沙箱调度、依赖注入（DI）容器代理、声明式 UI 贡献点注册以及权限能力（Capabilities）管控。

### 为什么需要插件宿主？

1. **模块化扩展**：允许第三方开发者或内置功能扩展课程引擎、白板工具、学习分析与 AI 智能体能力。
2. **多重安全隔离**：防止恶意代码或崩溃的第三方插件直接影响操作系统内核主线程。
3. **资源生命周期自治**：通过自动资源追踪机制（`ResourceTracker`），确保插件停用或卸载时能够无残留地清理已注册的命令、事件监听器、定时器与数据库链接。

### 核心实现位置

- **插件宿主主逻辑**: `packages/core/plugin-host/index.ts`
- **生命周期管理器**: `packages/core/plugin-host/plugin-lifecycle-manager.ts`
- **环境上下文构建器**: `packages/core/plugin-host/context-builder.ts`
- **资源追踪器**: `packages/core/plugin-host/resource-tracker.ts`
- **声明式贡献注册表**: `packages/core/plugin-host/contribution-registry.ts`
- **能力关卡网关**: `packages/core/plugin-host/plugin-capability-gateway.ts`
- **Worker 线程池管理器**: `packages/core/worker-runtime/worker-manager.ts`
- **ESM 模块动态加载器**: `packages/core/esm-loader/esm-loader.ts`

---

## 2. 三档物理运行模式 (Three Execution Modes)

OpenLearn V2 插件系统支持三种执行模式：`inline`（进程内）、`worker`（Worker Thread）、`process`（子进程）。**未受信的第三方 ZIP 插件一律被强制为 `process`**。

```mermaid
graph TD
    subgraph "Main Process (Node.js Environment)"
        Kernel["Platform Kernel / Composition Root"]
        PH["PluginHost Instance"]
        SR["ServiceRegistry (DI Container)"]
        CB["CommandBus / EventBus"]
        WM["WorkerManager"]
    end

    subgraph "Inline Execution Mode"
        Preloaded["Preloaded Built-in Plugins<br/>(@openlearn/plugin-vfs, management, etc.)"]
    end

    subgraph "Worker Thread Sandbox Isolation Mode"
        W1["Worker Thread 1: Trusted Plugin A"]
        W2["Worker Thread 2: Trusted Plugin B"]
    end

    subgraph "Child Process Sandbox Isolation Mode"
        P1["Child Process 1: Third-Party Plugin A"]
        P2["Child Process 2: Third-Party Plugin B"]
    end

    PH -->|Direct Activation| Preloaded
    Preloaded <-->|Direct Service Call| SR

    PH -->|Launch & Manage| WM
    WM -->|Spawn| W1
    WM -->|Spawn| W2
    WM -->|Spawn| P1
    WM -->|Spawn| P2

    W1 <-->|IPC / MessageChannel Proxy| PH
    W2 <-->|IPC / MessageChannel Proxy| PH
    P1 <-->|IPC Proxy| PH
    P2 <-->|IPC Proxy| PH
```

### A. 内联模式 (Inline Mode)

- **运行位置**：主进程内存中。
- **适用场景**：内核级系统插件（如 `@openlearn/plugin-vfs`、`management`、`ai-planner`）。
- **特点**：高吞吐量、低延迟通信，可通过内存闭包直接调用内核 API。

### B. Worker 线程模式 (Worker Thread Mode)

- **运行位置**：独立的 `worker_threads.Worker` 线程，仍与宿主共享操作系统进程。
- **适用场景**：已列入 `OPENLEARN_TRUSTED_INLINE_PLUGINS`，或入口位于 `packages/plugins` 的插件，在清单里显式选择 `worker`。
- **特点**：
  - **线程隔离**：不能直接读主进程的全局变量。
  - **RPC 消息转发**：通过 `IWorkerTransport` 与 `MessageChannel` 传输 JSON/Structured-Clone 消息。
  - **崩溃容错**：该线程崩溃不带走其他插件；它不是操作系统级沙箱。

### C. 子进程模式 (Process Mode)

- **运行位置**：独立子进程。未列入白名单、且文件不在内置目录的插件，即使清单写 `inline` 或 `worker`，也会落到这里。manifest id 的 `@openlearn/` 前缀不能单独获得进程内身份。
- **特点**：最小环境变量、Node 权限模型，以及默认拒绝的出站网络（已批准域名经宿主代理）。内存与 CPU 另有上限。详见 `docs/plugin/plugin-security-migration.md`。

---

## 3. 沙箱 IPC 与 Bridge SDK 代理机制

交互式课件运行在 `<iframe sandbox="allow-scripts allow-forms allow-downloads">` 中，不带 `allow-same-origin`。远程插件前端使用另一条通道：`sandbox="allow-scripts"` 的不透明源 iframe，经 `postMessage` 调用宿主。两者都不共享父页面的 `window`。课件侧使用 **Bridge SDK Proxy** 穿透沙箱：

```mermaid
sequenceDiagram
    participant Iframe as Iframe Sandbox (Courseware / UI)
    participant BridgeSDK as Bridge SDK Proxy
    participant Parent as Main App Window / Express Host
    participant PluginHost as PluginHost Kernel

    Iframe->>BridgeSDK: window.postMessage(event, targetOrigin='null')
    Note over BridgeSDK: Proxy intercept & normalize targetOrigin -> '*'
    BridgeSDK->>Parent: postMessage(normalizedEvent)
    Parent->>PluginHost: Route to CommandBus / EventBus
    PluginHost-->>Parent: Event Execution Result
    Parent-->>BridgeSDK: postMessage(response)
    BridgeSDK-->>Iframe: Resolve Promise / Callback
```

实现文件：

- `server/utils/bridge-sdk.ts`

---

## 4. 上下文与依赖注入 (PluginContext & DI Architecture)

插件在激活时被传入一个专用的上下文对象 `PluginContext`。

```typescript
export interface PluginContext {
  // 9 大核心服务代理
  services: {
    commandBus: ICommandBusService;
    eventBus: IEventBusService;
    actionRegistry: IActionRegistryService;
    capability: ICapabilityService;
    processManager: IProcessService;
    storage: IStorageService;
    ai: IAIService | null; // AI Provider 未配置时为 null（运行时判定）
    pointsDimension: IPointsDimensionRegistry | null;
    pointsLedger: IPointsLedgerService | null;
  };
  pluginId: string;
  manifest: Manifest;
  resolve<T>(token: Token<T>): Promise<T>;
  provide<T>(token: Token<T>, instance: T): Promise<void>;
  db: PluginDatabaseAPI;
  log: IPluginLogger;
  contributions: ContributionAccessor;
  config: IConfigService;
  http: IPluginHttpRouter; // worker 模式 RESTful 路由注册
  i18n: PluginI18nAPI; // 插件文案 i18n
  require(moduleName: string): any;
}
```

> ⚠️ 以上为节选快照（`packages/core/plugin-host/types.ts` 为权威，字段随版本增减——如 worker 模式还有动态注入的 `ctx.reportProgress`，见[插件生命周期](plugin-lifecycle.md)）。

````

### 上下文包装器与代理拦截 (`buildContext`)

位于 `packages/core/plugin-host/context-builder.ts`：

1. **自动资源接管**：所有注册到 `commandBus` 或 `eventBus` 的处理器与订阅会被自动包装并注册到 `ResourceTracker` 中。
2. **能力约束检查**：在调用敏感能力时自动透传插件 actor ID (`plugin:${manifest.id}`) 进行权限过滤。
3. **依赖校验 (`skipTokens`)**：在激活前若检测到 manifest 中声明的 `optional` 依赖不满足 SemVer 兼容版本，`buildContext` 会自动将该服务在 `services` 对象中置为 `null`，防止非法的 API 调用。

---

## 5. 自动资源管理与清理机制 (ResourceTracker)

实现位置：`packages/core/plugin-host/resource-tracker.ts`

先分清两类资源——混在一起会让人去找一个**不存在的返回值**：

| 类别         | 例子                                                                                                                                     | 谁负责回收                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 宿主自动回收 | `commandBus.registerHandler()`、`eventBus.subscribe()`、`ctx.ui.*` 前端注册表、`ctx.services.pointsDimension.registerDimension()`       | 停用/卸载时宿主统一注销；插件拿不到也无需持有 Disposable       |
| 插件自管     | 自建定时器、子进程 / Worker、第三方连接（DB/HTTP/Redis 客户端）、`ctx.resolve()` 拿到的**裸注册表**注册项                                 | 必须在 `deactivate()` 里显式清理，否则泄漏                      |

`Disposable` 契约只约束第二类（宿主包装层会把通过 `ctx` 包装 API 注册的资源自动包成 Disposable）：

```typescript
export interface Disposable {
  dispose(): void;
}
````

> `eventBus.subscribe(type, handler)` 返回 `Promise<void>`，**没有** Disposable 可拿；
> 主动退订用 `eventBus.unsubscribe(type, handler)`（需自己保留 handler 引用）。宿主停用时也会自动退订。

当插件触发停用（`deactivatePlugin`）或卸载（`uninstallPlugin`）时，`PluginHost` 自动调用：

```typescript
resourceTracker.disposeAll(pluginId);
```

该操作**按资源的原始登记（追加）顺序**依次调用每个资源的 `dispose()`——源码注释与 `disposeAll` 中的 `for (const disposable of list)` 正序遍历都是明写的，**不是 LIFO 逆序**。

容错语义分两层，需分别理解：

- **停用层**：`PluginHost.deactivatePlugin` 把插件的 `deactivate()` 放进 `Promise.race` 并设 5 秒超时（`DEACTIVATION_TIMEOUT_MS`），且该 `try` 带 `finally`，`finally` 中调用 `disposeAll`、置状态为 `INACTIVE`、删除实例、注销热重载、写回 DB 的 `inactive`，并 `capService.revokeAll(actorId)` 撤销能力。所以「`deactivate` 超时或抛错仍会进入强制清理」这一点是成立的。
- **资源层**：`ResourceTracker.disposeAll` 内部**没有** `finally` 兜底。它对每个资源各自包一个 `try/catch`，某个 `dispose()` 抛错只 `console.error` 并继续，全部尝试结束后才 `resources.delete(pluginId)`。因此清理不具备原子性，中途失败不会中断也不会回滚已完成的清理。

由此得到两条实践约束：

- 若某个 `dispose()` 挂死（既不返回也不抛错），`disposeAll` 会一直阻塞在那里，后续资源不会被清理；`DEACTIVATION_TIMEOUT_MS` 只约束 `deactivate()` 本身，不会中断已在执行的 `disposeAll`。
- 顺序是正序释放，**后注册的资源先于先注册的资源被释放**。若后注册资源持有先注册资源的引用（如「先建连接、后挂心跳定时器」），定时器会先被清理而连接仍在，通常安全；但反过来——先注册依赖者、后注册被依赖者——就会在依赖已被释放后访问失效对象。插件应让传给 `ResourceTracker` 的资源之间**互不依赖**，而不是依赖 LIFO 顺序。

`pluginId` 不在追踪表中时 `disposeAll` 静默返回（幂等，无副作用）。

---

## 6. 声明式贡献注册表 (ContributionRegistry)

实现位置：`packages/core/plugin-host/contribution-registry.ts`

插件可在其 `manifest.json` 中声明 UI 贡献点（如教师端 Tab 页面、学生端工具箱组件、课堂微应用）。`ContributionRegistry` 在插件安装时无须激活代码即可解析并建立索引：

```json
{
  "contributes": {
    "classroom.tool": [
      {
        "id": "quiz-tool",
        "name": "互动答题卡",
        "commandType": "quiz.open"
      }
    ],
    "teacher.tab": [
      {
        "id": "homework-tab",
        "label": "作业批改中心",
        "position": 10
      }
    ]
  }
}
```

管理面板与主应用可通过 `ctx.contributions.list()` 或 `pluginHost.getContributionRegistry()` 实时检索已配置的 UI 插槽元数据。

---

## 7. 共享模块安全白名单

为平衡安全性与 CJS/ESM Bundle 大小，插件在 Node.js 环境下通过 `ctx.require(moduleName)` 引用共享模块时，`PluginHost` 强行校验白名单（定义于 `packages/core/plugin-host/types.ts`）：

- `recharts`
- `react-markdown`
- `jspdf`
- `jspdf-autotable`
- `exceljs`（需在 `package.json` dependencies 中安装）
- `lucide-react`
- `uuid`

引用不在白名单中的第三方 Node 模块将强行抛错：宿主侧为 `Shared module "X" is not registered.`（context-builder.ts），worker 侧为 `Shared module "X" is not available in worker: …`（bootstrap message-handler）。

---

## 8. 插件统一安全网关与 RESTful API 隔离机制 (PluginApiGateway)（v0.3.11 新增）

实现位置：

- **安全网关中间件**: `server/routes/plugin-api-gateway.ts`
- **路由分发总线**: `packages/core/plugin-host/http-router.ts`
- **挂载入口**: `server/routes/plugins.ts`

OpenLearn V2 允许插件通过 `ctx.http` 导出轻量 RESTful API。为确保系统安全性，所有外部 HTTP 流量均被收敛至统一入口 `/api/plugins/:pluginId/*`，并在派发前强制穿透六道纵深安全防御：

```mermaid
graph TD
    Client["Client Request (Cookie / Bearer)"] --> Gate["PluginApiGateway Middleware"]

    subgraph "Six Defensive Gates"
        Gate --> G1["1. 保留动作避让 (config / toggle 等)"]
        G1 --> G2["2. 路径遍历检测 (双重 .. 校验 -> 400)"]
        G2 --> G3["3. Payload 硬限制 (≤ 1MB -> 413)"]
        G3 --> G4["4. 滑动窗口限流 (单端点 120 req/min -> 429)"]
        G4 --> G5["5. 认证与 RBAC 守卫 (auth: false 且管理员已批准才免验, 否则 401/403)"]
    end

    G5 --> Dispatch{"执行模式"}

    subgraph "Inline Execution"
        Dispatch -->|Direct Dispatch| Router["PluginHttpRouter (Main Thread)"]
    end

    subgraph "Worker Thread Isolation"
        Dispatch -->|httpRequest RPC| WorkerBridge["WorkerManager (5000ms 熔断)"]
        WorkerBridge -->|Structured DTO| WorkerRouter["Worker PluginHttpRouter"]
        WorkerRouter -->|httpResponse RPC| WorkerBridge
    end

    Router --> G6["6. 响应清洗 (强制剥离 Set-Cookie / CSP / CORS)"]
    WorkerBridge --> G6
    G6 --> Response["Sanitized Safe Response"]
```

### 核心安全防线说明：

1. **系统保留动作避让**：核心动作（如 `config`, `toggle`, `contributions`）无缝放行至系统管理控制器，避免路由被恶意劫持。
2. **路径遍历防护 (Path Traversal)**：对原始子路径及规范化路径执行双重检测，识别包含 `..` 或 `%2e%2e` 的路径遍历尝试，直接拒绝并返回 `400 Bad Request`。
3. **Payload 体积硬限制**：请求体上限严格限制为 **1MB**（超限返回 `413 Payload Too Large`），大文件上传强制引导至平台统一 `IStorageService` 存储通道，防止 Node.js 主线程或 Worker 线程 OOM。
4. **IP + 插件级内存滑动窗口限流器**：单端点默认 120 req/min，超限返回 `429 Too Many Requests` 及 `Retry-After` 标头，防御 DoS 与频繁刷接口。
5. **前置认证与细粒度 RBAC 守卫**：解析 Cookie 会话（`edu_os_token`）与 Bearer Token。未登录拦截（401），角色不符拦截（403）。`auth: false` 只是插件的公开申请，还须管理员把 `METHOD + path` 记入 `plugin_public_routes` 后才匿名放行。
6. **响应头安全脱敏清洗**：出站前强制剥离 `Set-Cookie`、`Content-Security-Policy`、`Access-Control-Allow-Origin` 等高危标头，从根本上防止插件窃取客户端会话或削弱全站安全策略。
7. **Worker 跨线程纯 DTO 隔离**：Worker 沙箱插件通过只读 `PluginApiRequest` DTO 接收参数，绝不持有或访问原生 Express `req`/`res` 实例，并享有 5000ms 超时熔断保护（超时返回 `504 Gateway Timeout`）。
