# SDK 与平台兼容矩阵

<!-- doc-version: sdk=3.8.0 platform=0.8.1 -->

> **适用范围**：`@openlearn/plugin-sdk@3.8.0` ↔ OpenLearn-Next `0.8.1`
>
> 本页是 P4-3 的契约落库：说明哪个 SDK 版本能装到哪个平台版本、安装/启用各路径
> 在什么时候拦截、以及 `engines.openlearn` 与 `requires` 的区别。判定语义的完整
> 说明见[插件平台版本适配](../plugin/plugin-platform-compatibility.md)。

---

## 1. 当前基线

| 项                   | 值                                                                    |
| -------------------- | --------------------------------------------------------------------- |
| 平台版本             | `0.8.1`（`package.json`）                                             |
| Plugin SDK           | `3.8.0`（`packages/plugin-sdk/package.json`）                         |
| 平台版本判定单一实现 | `packages/core/plugin-host/platform-compat.ts`                        |
| 安装期拦截错误       | `PlatformIncompatibleError` / `PLUGIN_ENGINE_INCOMPATIBLE` / HTTP 400 |

`engines.openlearn` 的判定只有一份实现；安装、升级、启用、热重载、重启恢复五条
路径都调用它，不允许各写一套 `semver.satisfies`。

## 2. 版本对应关系

| SDK 版本       | 平台版本                   | 状态     | 说明                                                                  |
| -------------- | -------------------------- | -------- | --------------------------------------------------------------------- |
| `3.8.x`        | `0.8.x`                    | **支持** | 当前回归基线；`audit-tools/run.sh` 与插件 canary 按此组合验证         |
| `3.7.x`        | `0.7.x`                    | 维护     | 旧平台组合；在 `0.8.x` 上不承诺全量回归，声明了不兼容区间时安装即拒绝 |
| `3.6.x` 及以下 | `≤0.7.x`                   | 不支持   | 不再进入回归矩阵；升级前先升 SDK                                      |
| 任意           | 未声明 `engines.openlearn` | 放行     | 兼容存量插件包；插件中心显示中性提示，`compatible = null`             |
| 任意           | 声明了非法区间             | **拒绝** | fail-closed：坏配置不能当通配                                         |

> 表中的「支持」指纳入本仓库回归与 canary 的组合，不等同于 npm 上的所有历史版本。

## 3. `engines.openlearn`：安装期硬校验

```json
{
  "engines": {
    "openlearn": ">=0.8.0 <0.9.0"
  }
}
```

| 路径               | 行为                                                              |
| ------------------ | ----------------------------------------------------------------- |
| 安装（源码 / ZIP） | 不在区间内 → 抛 `PlatformIncompatibleError`，HTTP 400，插件不落库 |
| 升级               | 同上                                                              |
| 启用               | 同上；插件保持 `disabled`                                         |
| 热重载             | 同上                                                              |
| 重启恢复           | 不激活，状态置 `ERROR` 并持久化，不抛异常阻塞启动                 |

错误响应中的 `code` 固定为 `PLUGIN_ENGINE_INCOMPATIBLE`，前端按 `code` / `reason`
分支，不要嗅探消息文本。`reason` 四态：`incompatible` / `undeclared` /
`invalid-range` / `invalid-platform-version`。

## 4. `requires`：服务依赖校验

`requires` / `optional` 描述的是 **DI 服务依赖**，不是平台版本：

```json
{
  "requires": ["@openlearn/core:ICommandBusService@^1.0.0"],
  "optional": ["@openlearn/core:IAIService@^1.0.0"]
}
```

| 阶段       | 校验内容                                         | 不满足时                                                                                            |
| ---------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| 安装       | 条目格式（`@scope/domain:IServiceName[@range]`） | manifest 校验失败，安装被拒                                                                         |
| 激活       | 服务是否已注册、Token 版本是否落在声明区间       | `requires` → 抛 `SemverMismatchError`，激活失败；`optional` → 对应 `ctx.services` 为 `null`，不阻塞 |
| 跨插件服务 | 提供方 `manifest.provides` 是否声明              | 阻塞激活并给出缺失项                                                                                |

`requires` **不在安装期解析实现**：插件可能先装、依赖后装/后启用。把服务依赖
提前到安装期硬拦会把合法的安装顺序判死，因此安装期只做格式校验。

## 5. 三档隔离与 SDK 契约

| 模式      | 代码位置      | SDK 导入                              | 能力/资源回收                                 |
| --------- | ------------- | ------------------------------------- | --------------------------------------------- |
| `inline`  | 宿主进程      | 直接 `import '@openlearn/plugin-sdk'` | `ResourceTracker`                             |
| `worker`  | Worker Thread | 宿主符号链接解析 SDK                  | `terminateWorker` + `ResourceTracker`         |
| `process` | 子进程        | 同上，最小 env                        | `terminateWorker`（`isolateKind: 'process'`） |

三档的激活/停用/重启回归见
`server/__tests__/canary/plugin-compatibility.test.ts` 的「三档隔离 canary」用例；
真实子进程原语由 `packages/core/worker-runtime/__tests__/` 覆盖。

## 6. 自查命令

```bash
# 平台版本与 SDK 版本
node -p "require('./package.json').version"
node -p "require('./packages/plugin-sdk/package.json').version"

# 文档版本戳一致性（sdk / platform 标记）
node scripts/check-doc-version.mjs

# 平台兼容判定单测
pnpm exec vitest run packages/core/plugin-host/__tests__/platform-compat.test.ts

# 槽位清单与 SDK 契约
node scripts/gen-slot-inventory.mjs --check
node scripts/generate-slot-contracts.mjs --check
```

---

## 7. 变更规则

- 抬平台 minor 版本时，同步更新本页「当前基线」与相关文档的 `<!-- doc-version -->` 标记；
- 抬 SDK minor 版本时，先确认三档隔离 canary 与 `platform-compat` 单测通过，再更新本页；
- 不允许只改文档不改 `engines` 判定实现，反之亦然 —— 两边由 `check-doc-version.mjs`
  与 `platform-compat.test.ts` 各自兜底。
