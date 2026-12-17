#!/usr/bin/env node
/**
 * 端点清单生成器（P0-4）。
 *
 * 扫描 `server/routes/*.ts` 与 `server.ts` 里的 `app.<method>(path, ...middlewares, handler)`
 * 调用点，输出 `docs/reference/route-inventory.md`。清单给后续改造用：
 *
 * - P2-1 的授权矩阵从这里取「端点 → 鉴权中间件 → 数据范围」；
 * - P1/P3 改路由前先看清单，避免遗漏同路径的多个注册点（例如 retired 分支）。
 *
 * 口径说明：
 * - 一个 `app.get(...)` 调用点算一个**注册点**，因此 for 循环里动态拼接的
 *   `${action}`、同一路径的 retired / active 两套分支都会各出现一次；
 * - 只认 TypeScript AST，不认注释里的示例代码（规划文档里的「506 + 4」把
 *   `plugin-api-gateway.ts` 的 JSDoc 示例也计入了文本匹配，实际注册点是 505 + 4）；
 * - 路径保持源码形态：字符串原样输出，模板字符串保留 `${...}` 便于人工核对。
 *
 * 用法：node scripts/gen-route-inventory.mjs [--check]
 *   --check  只校验清单是否是最新（不写文件），过期时退出码 1（供后续 CI 使用）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUTES_DIR = path.join(ROOT, 'server', 'routes');
const SERVER_ENTRY = path.join(ROOT, 'server.ts');
const OUTPUT_FILE = path.join(ROOT, 'docs', 'reference', 'route-inventory.md');

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);

function listRouteFiles() {
  const files = fs
    .readdirSync(ROUTES_DIR)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => path.join(ROUTES_DIR, name));
  files.push(SERVER_ENTRY);
  return files;
}

function relativeFile(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

/** 路径参数只接受字面量 / 模板字符串；其它表达式原样保留，交给人工判断。 */
function renderPath(node, sourceFile) {
  if (!node) return '（未提供路径）';
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    const spans = node.templateSpans
      .map((span) => `\${${span.expression.getText(sourceFile)}}${span.literal.text}`)
      .join('');
    return `${node.head.text}${spans}`;
  }
  return node.getText(sourceFile).replace(/\s+/g, ' ');
}

/** 中间件统一压成一行，过长时截断，避免 markdown 表格被撑爆。 */
function renderMiddleware(node, sourceFile) {
  const text = node.getText(sourceFile).replace(/\s+/g, ' ').trim();
  // 内联箭头函数（如 /metrics 的认证包装）直接贴整段源码没有可读性，
  // 只保留能说明鉴权口径的关键调用。
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const scoped = /requireScopedAuth\(\s*['"][^'"]+['"]\s*\)/.exec(text);
    if (scoped) return `内联：${scoped[0]}`;
    const auth = /requireAuth\(\s*[^)]*\)/.exec(text);
    if (auth) return `内联：${auth[0]}`;
    return '内联中间件';
  }
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function extractScope(middlewares) {
  for (const text of middlewares) {
    const scoped = /requireScopedAuth\(\s*['"]([^'"]+)['"]/.exec(text);
    if (scoped) return scoped[1];
    const declared = /declareDataScope\(\s*['"]([^'"]+)['"]/.exec(text);
    if (declared) return declared[1];
  }
  return null;
}

function collectFromFile(file) {
  const sourceFile = ts.createSourceFile(
    relativeFile(file),
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const routes = [];

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      HTTP_METHODS.has(node.expression.name.text)
    ) {
      const receiver = node.expression.expression;
      const receiverText = receiver.getText(sourceFile);
      if (receiverText === 'app' || receiverText.endsWith('.app')) {
        const method = node.expression.name.text.toUpperCase();
        const args = node.arguments;
        const middlewares = args.slice(1, -1).map((argument) => renderMiddleware(argument, sourceFile));
        const scope = extractScope(middlewares);
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        routes.push({
          method,
          path: renderPath(args[0], sourceFile),
          middlewares,
          scope,
          line: line + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return routes;
}

function classify(route) {
  if (route.scope) return 'declared';
  if (route.middlewares.some((text) => /(^|[^\w.])requireAuth\(/.test(text))) return 'role-gated';
  if (route.middlewares.length > 0) return 'custom';
  return 'anonymous';
}

function escapeCell(value) {
  return String(value).replace(/\|/g, '\\|');
}

function inlineCode(value) {
  return `\`${String(value).replace(/`/g, '\\`')}\``;
}

function buildMarkdown(groups) {
  const allRoutes = groups.flatMap((group) => group.routes);
  const totals = {
    total: allRoutes.length,
    declared: allRoutes.filter((route) => classify(route) === 'declared').length,
    roleGated: allRoutes.filter((route) => classify(route) === 'role-gated').length,
    custom: allRoutes.filter((route) => classify(route) === 'custom').length,
    anonymous: allRoutes.filter((route) => classify(route) === 'anonymous').length,
  };

  const methods = {};
  for (const route of allRoutes) methods[route.method] = (methods[route.method] || 0) + 1;

  const routeFileCount = groups
    .filter((group) => group.file !== 'server.ts')
    .reduce((sum, group) => sum + group.routes.length, 0);
  const inlineCount = totals.total - routeFileCount;

  const lines = [];
  lines.push('# 路由端点清单');
  lines.push('');
  lines.push('> 本文件由 `node scripts/gen-route-inventory.mjs` 生成，请勿手工编辑。');
  lines.push(
    '> 扫描口径：`server/routes/*.ts` 与 `server.ts` 中的 `app.<method>(path, ...middlewares, handler)` 调用点。',
  );
  lines.push(
    '> 一个调用点算一个注册点：for 循环里的动态路径按调用点计一次（运行时展开为多条），retired/active 两套分支各计一次。',
  );
  lines.push(
    '> 与计划的 506 + 4 差异：文本匹配把 `server/routes/plugin-api-gateway.ts` 的 JSDoc 示例行也计入了；按 AST 实际注册点为 505 + 4。',
  );
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('| 来源 | 注册点 |');
  lines.push('| --- | ---: |');
  lines.push(`| \`server/routes/*.ts\` | ${routeFileCount} |`);
  lines.push(`| \`server.ts\`（内联） | ${inlineCount} |`);
  lines.push(`| **合计** | **${totals.total}** |`);
  lines.push('');
  lines.push('| 方法 | 数量 |');
  lines.push('| --- | ---: |');
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'ALL']) {
    if (methods[method]) lines.push(`| ${method} | ${methods[method]} |`);
  }
  lines.push('');
  lines.push('| 鉴权口径 | 数量 | 说明 |');
  lines.push('| --- | ---: | --- |');
  lines.push(`| 已声明数据范围 | ${totals.declared} | \`requireScopedAuth(...)\` / \`declareDataScope(...)\` |`);
  lines.push(`| 仅角色认证 | ${totals.roleGated} | \`requireAuth(...)\`，未声明数据范围 |`);
  lines.push(`| 自定义守卫 | ${totals.custom} | 业务中间件（如白板写权限），需人工评估数据范围 |`);
  lines.push(`| 匿名 | ${totals.anonymous} | 未挂认证中间件 |`);
  lines.push('');

  for (const group of groups) {
    if (group.routes.length === 0) continue;
    lines.push(`## ${group.file}（${group.routes.length} 个）`);
    lines.push('');
    lines.push('| 方法 | 路径 | 鉴权中间件 | 数据范围 | 行 |');
    lines.push('| --- | --- | --- | --- | ---: |');
    for (const route of group.routes) {
      const middleware = route.middlewares.length
        ? route.middlewares.map((text) => inlineCode(escapeCell(text))).join(' + ')
        : '—（匿名）';
      lines.push(
        `| ${route.method} | ${inlineCode(escapeCell(route.path))} | ${middleware} | ${
          route.scope ? inlineCode(route.scope) : '—'
        } | ${route.line} |`,
      );
    }
    lines.push('');
  }

  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const groups = listRouteFiles().map((file) => ({
    file: relativeFile(file),
    routes: collectFromFile(file),
  }));
  // 用仓库同一份 Prettier 配置格式化，保证生成结果能过 `format:check`。
  const markdown = await prettier.format(buildMarkdown(groups), { parser: 'markdown' });

  if (checkOnly) {
    const current = fs.existsSync(OUTPUT_FILE) ? fs.readFileSync(OUTPUT_FILE, 'utf8') : '';
    if (current !== markdown) {
      console.error('[route-inventory] 清单已过期：请运行 node scripts/gen-route-inventory.mjs');
      process.exitCode = 1;
      return;
    }
    console.log('[route-inventory] 清单与代码一致。');
    return;
  }

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, markdown, 'utf8');

  const total = groups.reduce((sum, group) => sum + group.routes.length, 0);
  const routeFiles = groups.filter((group) => group.file !== 'server.ts').length;
  console.log(`[route-inventory] 已写入 ${relativeFile(OUTPUT_FILE)}`);
  console.log(`[route-inventory] 注册点 ${total} 个（${routeFiles} 个路由文件 + server.ts 内联）`);
}

main().catch((error) => {
  console.error(`[route-inventory] FATAL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
