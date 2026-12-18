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

# 4) 以远端 main 的真实 SHA 为准：state=merged 也可能根本没落地（见「已知 CLI 坑」）
gitee pr view <n> -R aymwoo/openlearn-next --json | grep -o '"state":"[^"]*"'
git ls-remote origin refs/heads/main

# 5) 本地对齐 + 清理
git checkout main && git pull --ff-only
git ls-remote --heads origin | grep '<head-branch>'   # 若还在，手动删
git push origin --delete <head-branch>
git worktree remove <path>                            # 若用了独立工作树
git branch -D <head-branch>
```

## 已知 CLI 坑

| 现象                                                                 | 真相                                                                                                             | 应对                                                                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `failed to merge PR #N: gitee: HTTP 200: Pull Request 已成功合并`    | 合并**成功**了，CLI 把 200 当异常                                                                                | 用 `gitee pr view <n> --json` 的 `state` / `merged_at` 判定                                                          |
| `--method merge` 输出 `Merged PR #N`、`state=merged`，但 `main` 不动 | **合并静默空转**：PR 变「幽灵」，无 `merge_commit_sha`，`gitee pr reopen` 还会被拒（「非关闭状态无法重新打开」） | 不要用 `--method merge`，改用 `--method squash`；合并后必须 `git ls-remote origin refs/heads/main` 核实 SHA 真的前进 |
| `--delete-branch` 没生效                                             | 同一条误报路径上后续清理被跳过                                                                                   | 手动 `git push origin --delete <branch>`                                                                             |
| `gitee pr review` 无 `-b` 时没有任何输出/提示                        | 已批准，但不留痕迹                                                                                               | 想留证据就带 `-b`                                                                                                    |
| `gitee issue view` / `gitee pr view` 加 `--json` 偶发解析失败        | CLI 在 JSON 后追加了升级提示                                                                                     | 管道里用 `python3 -c` 取字段，别直接 `jq`                                                                            |
| PR 正文要整段替换                                                    | `--body` 只接受一整段                                                                                            | 先写到文件，再 `--body "$(cat file)"`                                                                                |
| PR 正文里的图片只显示占位符                                          | Gitee **不渲染仓库相对路径**                                                                                     | 用 raw 绝对地址，见下节                                                                                              |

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
4. **本仓 CI 覆盖面本就有限**：Gitee Go 跑文档一致性（`scripts/check-docs-toctree.py` + `audit-tools/run.sh` + `scripts/check-doc-version.mjs`）与静态质量门禁（`pnpm lint`、编码、ESLint/格式预算、i18n、路由/授权/槽位清单、启动 DDL），但 `pnpm test`、启动冒烟、Playwright E2E 与完整 Sphinx 构建仍在本地与 Read the Docs 上（原因见 `.workflow/PRPipeline.yml` 末尾）。让一个仍然碰不到测试的流水线去置位合并闸，等于给「没验过的内容」发通行证。

若将来要自动化，前置条件是：① 单独的机器人账号 + 最小权限 token（只用 `pull_requests` 写）；② 流水线必须跑完与本地同口径的门禁（含 `pnpm test`）；③ 置位日志与 PR 评论双写留痕；④ 仍保留人类对 `main` 的最终合并动作。

## 附：链式（stacked）PR 的落地流程 —— Issue IL1B7P 的实测结论

当一期功能拆成多个**相互依赖**的 PR 时（后一个的 base 是前一个的分支），只能**串行**按依赖顺序落地。

**2026-12-09 实测修正**：本仓库必须用 `--method squash`，`--method merge` 不可用。

- 用 merge commit 合并 M1（!173）时，CLI 输出 `Merged PR #173`、`state=merged`，但 `main` 的 SHA 没有前进，API 也没有 `merge_commit_sha`——PR 成了「已合并但内容不存在」的幽灵，且 `gitee pr reopen 173` 被拒（「非关闭状态无法重新打开」），无法补救。
- 改用 squash 从同一分支另开 PR（!182）后一次落地。
- squash 会重写 SHA，而 `gitee pr edit` 只支持 `--title` / `--body` / `--draft`，**不能改 base**；上游被 squash 后，下游 PR 的 base 分支已失效（内容为空/不存在）。因此链式 PR 的落地方式是「逐级 rebase 到新 main → force-with-lease → 关旧 PR 开新 PR」，而不是「改 base」——网页虽然能改 base，但改完的 diff 仍会混入上游已 squash 的内容，不如重开来路清晰。

IL1B7P 积分商城三期的实际落地记录：

| 期  | 内容             | 旧 PR（base 为上一期） | 结果                                                            | 重新落地的 PR（base=`main`） |
| --- | ---------------- | ---------------------- | --------------------------------------------------------------- | ---------------------------- |
| M1  | 积分闭环收口     | !173                   | `--method merge` 静默空转：`state=merged` 但未落地、无法 reopen | !182（squash 落地）          |
| M2  | 履约底座         | !175                   | 上游 squash 后 base 失效，已 `close` 留档                       | !183（squash 落地）          |
| M3  | 插件可达性与门禁 | !177                   | 同上，已 `close` 留档                                           | !184（squash 落地）          |

`main` 实际推进：`ff1220eb`（!182）→ `d65e2fb7`（!183）→ `bc8e5eaa`（!184）。

严格顺序：M1 → M2 → M3，不可倒序或并行（M2 用到 M1 的接口，M3 用到 M2 的新端口）。

每级落地模板（以上游刚被 squash 落地为例）：

```bash
# a) 以最新 main 为基准 rebase 本分支
git fetch origin --prune
git switch <head-branch>
# --onto 的右界必须是「本分支历史里真实存在的旧上游提交」；
# 写成 rebase 后的新 tip 会因不是祖先而直接报错
git rebase --onto origin/main <该分支父提交的旧 SHA>

# b) rebase 之后必须重跑全部门禁（历史变了，生成物可能漂移）
pnpm format:check
pnpm lint
node scripts/check-lint-budget.mjs
pnpm test
python3 audit-tools/agent_facts.py --check   # 漂移则重生成并 amend 进同一提交

# c) 只推本分支（force-with-lease，不要用 --force）
git push --force-with-lease origin <head-branch>

# d) 关闭失效的旧 PR（留一条说明，便于回溯）
gitee pr comment <old> -R aymwoo/openlearn-next -b "上游已 squash 落地、base 失效，内容改由新 PR 提交，故关闭留档"
gitee pr close <old> -R aymwoo/openlearn-next

# e) 以 base=main 新开 PR 并过双闸
gitee pr create --no-tui --base main --head <head-branch> -t "<type>(scope): ..." --body "$(cat body.md)"
gitee pr review <new> --no-tui -R aymwoo/openlearn-next -b "LGTM: rebase 到最新 main、门禁全绿"
gitee api /repos/aymwoo/openlearn-next/pulls/<new>/test -X POST -f force=true

# f) squash 合并
gitee pr merge <new> -R aymwoo/openlearn-next --method squash

# g) 强制核实：state=merged 不能证明落地
git ls-remote origin refs/heads/main
git fetch origin --prune
git ls-tree --name-only origin/main <本期标志性文件>   # 必须在主干树里列出
```

几点硬性要求：

- **`state=merged` 不是成功证据**：只认 `git ls-remote origin refs/heads/main` 的 SHA 前进 + `git ls-tree origin/main` 能列出本期标志性文件。!173 就是「`state=merged` 但什么都没落地」。
- **`--onto` 右界取旧 SHA**：下游分支自身历史仍保留旧上游提交，删掉远程上游分支不影响 rebase。
- **门禁在 rebase 之后重跑**：不要复用 rebase 前的结论；`agent_facts`、schema 金样这类生成物最容易漂移。
- **不要依赖 `--delete-branch`**，合完手动删（见上文已知坑）；下游 rebase 完成前不要删上游分支，避免混淆右界。

> 授权规则不变：AI Agent 不自动合并，需人类逐条明确指令（如「合并 M2」）。

## 相关文档

- [`AGENTS.md`](https://gitee.com/aymwoo/openlearn-next/blob/main/AGENTS.md) 第 3 节（本地质量门禁）、第 4 节（人类授权合并）
- [`docs/ops/gitee-github-main-sync.md`](gitee-github-main-sync.md)：合并后 `main` 如何快进到 GitHub 归档副本
- [`docs/ops/gitee-mirror-sync-verification.md`](gitee-mirror-sync-verification.md)：镜像对齐的核对方法
