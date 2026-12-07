## 改动摘要

<!-- 一到三句话说明这次改了什么、为什么改。 -->

Closes: https://gitee.com/aymwoo/openlearn-next/issues/<issue-id>

## 改动要点（What）

-

## 设计取舍（Why）

<!-- 为什么选这个方案、放弃了哪些替代方案、有什么已知限制。 -->

## 测试计划

<!-- 列出实际执行并通过的验证项；UI 变更必须附截图或录屏证据。 -->

- [ ] `pnpm format:check`
- [ ] `pnpm lint`（CI 另跑等价的 `lint:strict`，本地无需重复）
- [ ] `node scripts/check-lint-budget.mjs`
- [ ] `pnpm test`
- [ ] （涉及文档时）`bash scripts/build-docs.sh` + `bash audit-tools/run.sh`
- [ ] 浏览器端实测（复现路径 → 预期 → 实际）

## 截图 / 录屏

<!-- UI 变更必填；非 UI 变更可删除本节。 -->

<!--
⚠️ Gitee 的 PR / Issue 正文**不渲染仓库相对路径**，写 `![...](.gitee/pr-assets/x.png)`
只会显示占位符。截图先提交进仓库（建议放 `.gitee/pr-assets/`），再用 raw 绝对地址引用：

    ![说明](https://gitee.com/aymwoo/openlearn-next/raw/main/.gitee/pr-assets/<文件名>.png)

注意 `raw/<默认分支>/`，默认分支是 main（写 master 会 404）。
-->
