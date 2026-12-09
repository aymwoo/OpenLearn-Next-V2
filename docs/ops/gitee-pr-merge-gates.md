# Gitee PR 的「审查 + 测试」双闸与合并流程

本仓库在 Gitee 上开启了 **审查（review）** 与 **测试（test）** 两道合并门禁。`gitee pr merge` 被拒时不会告诉你「还差哪一道」，只回一句 405，因此把完整流程固定在这里，避免每次现猜。

> 本文只描述**操作手法**。合并的**授权规则**仍在仓库根目录的 [`AGENTS.md`](https://gitee.com/aymwoo/openlearn-next/blob/main/AGENTS.md) 第 4 节：AI Agent 不得自主合并 PR，必须拿到人类维护者的明确指令（如「确认合并」「按 !99 → !98 的顺序合并」）。

## 两道闸分别是什么

| 闸   | 含义                                       | 打开方式                                                           | 权限             |
| ---- | ------------------------------------------ | ------------------------------------------------------------------ | ---------------- |
| 审查 | 至少一位审查人批准该 PR                    | `gitee pr review <n>`（`--force` 仅管理员）                        | 仓库成员         |
| 测试 | PR 指派的测试人（`testers`）接受了测试结果 | `POST /repos/{owner}/{repo}/pulls/<n>/test`，表单字段 `force=true` | `force` 仅管理员 |

两道闸的 405 文案不同，可以据此判断卡在哪：

```
gitee: HTTP 405: 此 Pull Request 未通过设置的审查     ← 先过审查
gitee: HTTP 405: 此 Pull Request 未通过设置的测试     ← 审查已过后卡在测试
```

## 标准合并流程

```bash
# 0) 先确认 main 没有前进，避免验证过的内容与实际合并的内容不一致
git fetch origin main
cd <PR 的工作树> && git merge origin/main      # 若 main 前进过，重跑门禁再推

# 1) 审查（带 -b 会同时留一条评论，适合把门禁结论写进 PR）
gitee pr review <n> -R aymwoo/openlearn-next -b "本地门禁：format:check / lint / lint:strict / lint-budget / pnpm test / build-docs / audit-tools 全绿。"

# 2) 测试闸（管理员 force 置位）
gitee api /repos/aymwoo/openlearn-next/pulls/<n>/test -X POST -f force=true

# 3) 合并：squash 保持主干线性
gitee pr merge <n> -R aymwoo/openlearn-next --method squash --delete-branch

# 4) 以 API 状态为准，不要看上一步的退出码（见「已知 CLI 坑」）
gitee pr view <n> -R aymwoo/openlearn-next --json | grep -o '"state":"[^"]*"'

# 5) 本地对齐 + 清理
git checkout main && git pull --ff-only
git ls-remote --heads origin | grep '<head-branch>'   # 若还在，手动删
git push origin --delete <head-branch>
git worktree remove <path>                            # 若用了独立工作树
git branch -D <head-branch>
```

## 已知 CLI 坑

| 现象                                                              | 真相                              | 应对                                                        |
| ----------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------- |
| `failed to merge PR #N: gitee: HTTP 200: Pull Request 已成功合并` | 合并**成功**了，CLI 把 200 当异常 | 用 `gitee pr view <n> --json` 的 `state` / `merged_at` 判定 |
| `--delete-branch` 没生效                                          | 同一条误报路径上后续清理被跳过    | 手动 `git push origin --delete <branch>`                    |
| `gitee pr review` 无 `-b` 时没有任何输出/提示                     | 已批准，但不留痕迹                | 想留证据就带 `-b`                                           |
| `gitee issue view` / `gitee pr view` 加 `--json` 偶发解析失败     | CLI 在 JSON 后追加了升级提示      | 管道里用 `python3 -c` 取字段，别直接 `jq`                   |
| PR 正文要整段替换                                                 | `--body` 只接受一整段             | 先写到文件，再 `--body "$(cat file)"`                       |
| PR 正文里的图片只显示占位符                                       | Gitee **不渲染仓库相对路径**      | 用 raw 绝对地址，见下节                                     |

## PR 正文里的截图引用

Gitee 的 PR / Issue 正文**不解析仓库相对路径**：写 `![...](.gitee/pr-assets/x.png)` 只会渲染成占位符（仓库里早先的 PR 多半也踩过这个坑，图片其实已在 `main` 上，只是引用方式不对）。

正确做法分两步：

1. **先把图片提交进仓库**，建议放 `.gitee/pr-assets/`（命名用 issue 号前缀，如 `il153v-teacher-activity-nav.png`）；
2. **正文里用 raw 绝对地址引用**，默认分支是 `main`：

   ```markdown
   ![教师端活动总览](https://gitee.com/aymwoo/openlearn-next/raw/main/.gitee/pr-assets/il153v-teacher-activity-overview.png)
   ```

注意三点：

- 路径里的分支必须是默认分支（本仓库是 `main`，写 `master` 会 404）；
- raw 地址会 302 跳到对象存储，是正常行为，浏览器直接渲染没有问题；
- 图片必须在**合并后**才可稳定访问（合并前 `raw/main` 上还没有该文件）。PR 尚未合并时若想自检，先用本地 `http://localhost:9000/...` 或等合并后再贴。

## 合并前的门禁（与 AGENTS.md 第 3 节一致）

按顺序跑完并在 PR 正文里贴实测数字：

```bash
pnpm format:check
pnpm lint && pnpm lint:strict
node scripts/check-lint-budget.mjs
pnpm test
bash scripts/build-docs.sh && bash audit-tools/run.sh && python3 scripts/check-docs-toctree.py
```

注意 Node 版本必须是 `.nvmrc` 里的 **24**：`better-sqlite3` 的 ABI 与主版本绑定，换到 26 会 `ERR_DLOPEN_FAILED`，且 Node 26 的 Web Storage 会让 jsdom 用例成片报 `Cannot read properties of undefined (reading 'clear')`。用 fnm 时执行 `fnm exec --using=24 -- pnpm test`。

`node scripts/check-lint-budget.mjs` 的基线在 [`config/lint-budget.json`](../../config/lint-budget.json)。**基线不得为了过一个 PR 而上调**：先清告警再 `--update` 收紧；若赤字来自 main 自身（PR 净增 0），另开一个小 PR 在 main 上收口，不要记到功能 PR 账上。

## 为什么没有把闸门自动化

可行路线是让 Gitee Go 流水线在检查通过后调 `POST /pulls/<n>/test` 自动置位，但**当前不启用**，原因按重要性排列：

1. **权限边界**：`force` 是管理员能力。把它放进流水线意味着仓库里存一个管理员 token（Secret），**任何能改工作流文件的人**都能通过 PR 拿到「批准并合并任意 PR」的能力。审查闸的意义正是拦住这种自转闭环。
2. **触发时机不对**：Gitee Go 的触发器是 PR 事件与 `main` 直推，它无法在「别人的 PR 合并前那一刻」按需置位；要覆盖就得对每个 PR 常驻一条流水线，成本高于收益。
3. **可审计性**：人工置位会在 PR 上留下批准记录与评论（谁批的、依据哪次门禁跑）。自动置位把这些证据合并成一条「机器人通过」，出问题时无法回溯。
4. **本仓 CI 覆盖面本就有限**：Gitee Go 只跑文档一致性（`scripts/check-docs-toctree.py` + `audit-tools/run.sh` + Node 步骤的 `scripts/check-doc-version.mjs` 与 `scripts/generate-slot-contracts.mjs --check`），完整构建与测试在本地与 Read the Docs 上。让一个覆盖面这么窄的流水线去置位合并闸，等于给「没验过的内容」发通行证。

若将来要自动化，前置条件是：① 单独的机器人账号 + 最小权限 token（只用 `pull_requests` 写）；② 流水线必须跑完与本地同口径的门禁（含 `pnpm test`）；③ 置位日志与 PR 评论双写留痕；④ 仍保留人类对 `main` 的最终合并动作。

## 附：链式（stacked）PR 合并顺序 —— Issue IL1B7P（M1 → M2 → M3）

当一期功能拆成多个**相互依赖**的 PR 时（后一个的 base 是前一个的分支），必须**串行**按依赖顺序合并，且**不要用 squash**：squash 会让主干丢掉前一期的提交，使下一个 PR 的 merge-base 退回改动前，diff 重复上一期内容。这类链式 PR 改用 **merge commit**，并在每步合并后把下一个 PR 的 base 指回 `main`（`gitee pr edit` 不支持改 base，需在 Gitee 网页 PR 顶部改「目标分支」）。

IL1B7P 积分商城的三条 PR：

| 顺序 | PR   | 内容                | 分支（head → base）                                                                              |
| ---- | ---- | ------------------- | ------------------------------------------------------------------------------------------------ |
| 1    | !173 | M1 积分闭环收口     | `codebuddy/IL1B7P-points-mall` → `main`                                                          |
| 2    | !175 | M2 履约底座         | `codebuddy/IL1B7P-points-mall-m2` → `codebuddy/IL1B7P-points-mall`（合并前改 base 为 `main`）    |
| 3    | !177 | M3 插件可达性与门禁 | `codebuddy/IL1B7P-points-mall-m3` → `codebuddy/IL1B7P-points-mall-m2`（合并前改 base 为 `main`） |

严格顺序：`!173 → !175 → !177`，不可倒序或并行（M2 用到 M1 的接口，M3 用到 M2 的新端口）。

每步模板（以第 N 条为例）：

```bash
# a) 若 main 已前进，先把最新主干并入该 PR 分支再重跑门禁
git fetch origin --prune
git switch <head-branch>
git merge origin/main           # 有冲突则解决后再跑门禁

# b) 双闸（review 必带 --no-tui；test 必须 force=true）
gitee pr review <n> --no-tui -R aymwoo/openlearn-next -b "LGTM: 本地门禁全绿"
gitee api /repos/aymwoo/openlearn-next/pulls/<n>/test -X POST -f force=true

# c) 改 base 为 main（仅第 2、3 条；在 Gitee 网页 PR 顶部改目标分支）
gitee pr view <n> --no-tui        # 确认 base 已是 main、diff 只剩本期
gitee pr diff <n> --no-tui | head -60

# d) 合并：用 merge commit（不要 squash）
gitee pr merge <n> -R aymwoo/openlearn-next --method merge
gitee pr view <n> --no-tui --json   # 以 state=merged 为准（CLI 可能把 200 误报成失败）

# e) 手动清理 + 对齐（--delete-branch 不可靠）
git push origin --delete <head-branch>
git fetch --prune origin
git switch main && git pull --ff-only
```

> 若维护者坚持 squash 线性历史：每次合并后必须把下一分支 `git rebase --onto origin/main <上一期 tip>` 再 `--force-with-lease` 推送，然后改 base，否则 diff 会重复上一期改动。链式 PR 默认不采用。

> 授权规则不变：AI Agent 不自动合并，需人类逐条明确指令（如「合并 !173」）。

## 相关文档

- [`AGENTS.md`](https://gitee.com/aymwoo/openlearn-next/blob/main/AGENTS.md) 第 3 节（本地质量门禁）、第 4 节（人类授权合并）
- [`docs/ops/gitee-github-main-sync.md`](gitee-github-main-sync.md)：合并后 `main` 如何快进到 GitHub 归档副本
- [`docs/ops/gitee-mirror-sync-verification.md`](gitee-mirror-sync-verification.md)：镜像对齐的核对方法
