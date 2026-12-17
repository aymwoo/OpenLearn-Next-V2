# 插件安全边界迁移（PL-01 至 PL-08）

<!-- doc-version: sdk=3.8.0 platform=0.8.1 -->

这次改的是第三方插件和宿主之间的信任边界。内置插件仍由内核 `registerPreloadedPlugin` 预加载，在宿主进程里激活，不经过 ZIP 安装路径。Vitest 在未设置 `OPENLEARN_ENFORCE_PLUGIN_ISOLATION=1` 时仍把夹具视为可进程内执行，第三方兼容测试因此继续走 inline。

## 身份

- `manifest.id` 以 `@openlearn/` 开头不再表示官方插件，也不再允许 inline / worker。
- 进程内执行只来自三处：预加载进宿主的内置代码、`OPENLEARN_TRUSTED_INLINE_PLUGINS` 里的精确 id、入口文件位于 `packages/plugins`。
- 插件中心上传的 ZIP 固定请求 `process`。服务端仍会按上面的规则再判一次。

## 能力

- 预加载内置插件继续自动获得清单里的非通配能力。
- 第三方插件的 `capabilitiesProposed` 只是申请。管理员安装时勾选「确认授予」，或请求带 `approveCapabilities: true` / `X-Approve-Capabilities: true`，对应行写入 `plugin_capability_grants` 后，下次激活才会 `grant`。
- `*`、`*:*`、`*:*:*` 不能写入批准表，也不会授予。插件上下文里的 `grant` 和 `revokeAll` 直接拒绝。
- 清单里写 `*` 不再因此打开积分账本或学期成绩服务的 Token 白名单。要这些服务，就声明对应的能力或 `requires`。

## 数据表与 SQL 隔离

- **安装作用域表前缀**：新建表统一使用 `plugin_<scopeId>_<table>`（`scopeId` = `plugins` 表主键：内置插件用规范标识如 `plugin__openlearn_plugin_vfs_scores`，外部上传插件用安装生成的 UUID），由 `pluginTablePrefix()`（`packages/core/plugin-host/plugin-tables.ts`）生成 —— `scopeId` 非字母数字下划线字符一律折成 `_`，防 SQL 注入也防跨实例撞名。SQL 守卫与卸载清理用 `listAllowedPluginTablePrefixes()` 兼容历史 `plugin_<uuid>_` / `plugin_<manifestId>_` 前缀。
- **AST 级 SQL 守卫**：引入 `assertPluginSqlAllowed` 词法解析器，彻底剥离注释（`--`、`/* */`）、字符串字面量、括号与别名，严格阻断逗号隐式 JOIN（`FROM own_table, users`）、注释注入与 `sqlite_master` 任意模式窃取。
- 直接对 `users`、`vfs_nodes`、提交、投票等平台内核核心表执行 SQL 会被绝对拒绝。
- 卸载会精确删除该安装实例对应的复合前缀与 UUID 前缀表；仅在无其他兄弟插件共享同一 `manifest.id` 时才清理历史旧前缀表，杜绝误删风险。
- `plugin_research_` 只给 `OPENLEARN_RESEARCH_SQL_PLUGINS` 里的精确 id。变量未设置时默认只有 `lianyun-course`。设成空字符串则关闭。

## 教师个人启用开关（Issue IL0WSX）

- `plugin_user_scopes`（迁移 094）记录「用户 × 插件」的个人启用偏好，**缺行 = 继承全局**；`effective = 全局 active AND 个人未停用`。
- 个人开关是**投影视图**：不调用 `activate`/`deactivate`、不新增 worker、不重建插件实例、不改动 `plugins.status`。
- **个人开关不绕过任何审批链**：`capabilitiesProposed` 的 `plugin_capability_grants`、网络出站 `plugin_net_host_grants`、公开路由 `plugin_public_routes` 仍由管理员唯一把关；教师只是在全局已授权的范围内选择自己是否使用。
- 服务端是唯一授权边界：插件列表、contributions、命令派发（`execute-command` / `sandbox-command`）与 REST 网关都按会话身份校验；`CapabilityGuard` 的 teacher 兜底含 `plugin:*`，因此**不能**靠 capability 串区分教师与管理员。
- 管理员恒等于全局（D3），学生本期不变（D2）；`plugin.set_user_scope` 为 `exposeToAgent: false`，不进入 AI 工具箱。

## 命令身份与沙箱桥

- 前端沙箱通过专用通道 `POST /api/plugins/:id/sandbox-command` 派发命令，由服务端权威数据库绑定 `plugin:<manifestId>` actor，剥离 `metadata.approved`。
- 即使管理员在线，沙箱发起的内核命令也必须进入待审批队列，杜绝 Confused Deputy 越权。
- 命令总线拒绝空 actor，不再回落到 `agent-system-0`。

## 前端沙箱

- 活跃插件的 `frontend.js` 在 iframe 中执行。iframe 拥有 `sandbox="allow-scripts"`，源是 `/plugin-sandbox/frame`。
- iframe 是**不透明源**（无 `allow-same-origin`）且**隐藏**（`display: none`）：插件代码不能访问宿主 DOM，也不能渲染任何用户可见内容。可见 UI 只能来自 manifest 声明式贡献（`contributes`），由宿主用自己的 React 渲染。
- 宿主注入的 `window.HostSharedDeps` **只存在于父页面**，iframe 的 `window` 是独立 realm，取不到。因此远程插件不应把 `react` 系列库设为 external（详见 `docs/reference/plugin-host-shared-deps.md` §0）。
- 长生命周期 RPC 监听器与激活 Promise 彻底解耦，防止插件初始化后 API 调用失效挂起。
- 接入 iframe 二次异常导航监控，一旦检测到内部重定向外逃行为立即安全熔断并销毁 frame。
- 插件前端加载失败或被熔断时，宿主**保留**该插件的 manifest 声明式贡献（它们由服务端插件宿主执行，与前端 bundle 无关），并在扩展点区域显示**显式错误态与重试入口**，而不是让 Tab 静默消失。
- `GET /plugins/...` 需要有效会话，和 `/uploads` 一样。

> 远程前端插件的完整能力边界与已确认的「声明式 slot DSL」方向，见 `docs/plugin/frontend-sandbox-capability-boundary.md`。

## 社区包认证

- 社区安装门禁只读设置（界面显式 1/0；未配置时默认开启）。未开启时，`install-from-url`、带下载地址的一键更新，以及带 `x-community-install` 的浏览器直传（包含超时回退路径）均被统一拦截并拒绝。该开关不能绕过权限或网络校验。环境变量不再控制此门禁。
- 社区包必须带 `integrity`（sha256 十六进制或 `sha256-` base64）和 `signature`（Ed25519 签名，支持绑定 manifest ID 与版本元数据）。公钥 PEM 放在 `OPENLEARN_COMMUNITY_PUBKEY`。
- 验签过程支持流式文件分块读取，防止大包占用过多主进程 V8 堆内存。

## 子进程出站网络与资源 Quota

- 权限策略不是 `off` 时，子进程入口加载 `plugin-net-preload.cjs`。原始 Socket、UDP (`dgram`)、DNS 全系列方法（包含 `Resolver.prototype`）、TLS 及 HTTP2 底层连接均被彻底封锁。
- `fetch` 与 `http(s).request` 将请求转发给宿主代发，宿主只代发已获批的主机名，并严格阻断 IPv4/IPv6 私有网段、环回地址与云厂商元数据（`169.254.169.254`）。
- 宿主代发放行第三方 API `Authorization` 头（Bearer Token），同时限制请求体 10MB、响应流 10MB，并注入全局 30 秒超时，防止宿主 OOM 崩溃。
- 默认采样 512MB RSS 和每个 10 秒窗口 8000 毫秒 CPU。**注意：进程资源 Quota 目前基于 Linux `/proc` 接口生效，非 Linux 系统自动跳过采样。**
