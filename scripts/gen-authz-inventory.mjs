#!/usr/bin/env node
/**
 * 授权矩阵生成器（P2-1）。
 *
 * 基于 P0-4 的端点扫描口径（`server/routes/*.ts` + `server.ts` 中的
 * `app.<method>(path, ...middlewares, handler)` 调用点），提取：
 *
 * - 认证中间件与角色下限（`requireAuth` / `requireScopedAuth`，含内联包装）；
 * - 数据范围声明（`requireScopedAuth(scope)` / `declareDataScope(scope)`）；
 * - handler 里的对象级校验线索（authorizeClass / authorizeClassroomControl 等）；
 * - 分类状态：declared / public / legacy-role / legacy-custom。
 *
 * 产出：
 * - `docs/reference/authorization-matrix.md`：人读矩阵；
 * - `server/security/authorization-baseline.json`：机器基线，供
 *   `route-data-scope.test.ts` 拦截「新增未声明 scope 的角色门禁路由」。
 *
 * 用法：node scripts/gen-authz-inventory.mjs [--check]
 *   --check  只校验两份产物是否与代码一致（CI / 本地门禁）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUTES_DIR = path.join(ROOT, 'server', 'routes');
const SERVER_ENTRY = path.join(ROOT, 'server.ts');
const ROUTE_INVENTORY = path.join(ROOT, 'docs', 'reference', 'route-inventory.md');
const OUTPUT_MD = path.join(ROOT, 'docs', 'reference', 'authorization-matrix.md');
const OUTPUT_BASELINE = path.join(ROOT, 'server', 'security', 'authorization-baseline.json');

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);

/** `requireScopedAuth` 在中间件层可执行的粗粒度角色下限（与 data-scope.ts 对齐）。 */
const SCOPE_ROLE_FLOOR = {
  public: [],
  authenticated: [],
  self: [],
  'class-member': [],
  'class-staff': ['teacher', 'administrator'],
  admin: ['administrator'],
};

const OBJECT_LEVEL_HINTS = [
  ['authorizeClassroomControl', /authorizeClassroomControl\s*\(/],
  ['authorizeClassroomRead', /authorizeClassroomRead\s*\(/],
  ['authorizeClassroomClassBinding', /authorizeClassroomClassBinding\s*\(/],
  ['authorizeClass', /(^|[^\w.])authorizeClass\s*\(/],
  ['authorizeLessonStaff', /authorizeLessonStaff\s*\(/],
  ['authorizeLessonParticipation', /authorizeLessonParticipation\s*\(/],
  ['canManageClassroomSession', /canManageClassroomSession\s*\(/],
  ['teacherOwnsClass/studentEnrolled', /teacherOwnsClass\s*\(|studentEnrolled\s*\(/],
  ['owner_user_id', /owner_user_id/],
];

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

function compact(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/** 中间件统一压成一行，过长时截断。 */
function renderMiddleware(node, sourceFile) {
  const text = compact(node.getText(sourceFile));
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const scope = /(?:requireScopedAuth|declareDataScope)\(\s*['"]([^'"]+)['"]/.exec(text);
    if (scope) return `内联：${scope[0]}`;
    const auth = /requireAuth\(\s*[^)]*\)/.exec(text);
    if (auth) return `内联：${auth[0]}`;
    return '内联中间件';
  }
  return text.length > 140 ? `${text.slice(0, 137)}...` : text;
}

function readRoles(text) {
  const roles = new Set();
  const authRe = /requireAuth\(([^)]*)\)/g;
  let match;
  while ((match = authRe.exec(text))) {
    for (const role of match[1].matchAll(/['"]([^'"]+)['"]/g)) roles.add(role[1]);
  }
  const scopedRe = /requireScopedAuth\(\s*['"][^'"]+['"]([^)]*)\)/g;
  while ((match = scopedRe.exec(text))) {
    for (const role of match[1].matchAll(/['"]([^'"]+)['"]/g)) roles.add(role[1]);
  }
  return Array.from(roles);
}

function readScope(middlewares) {
  for (const text of middlewares) {
    const scoped = /requireScopedAuth\(\s*['"]([^'"]+)['"]/.exec(text);
    if (scoped) return scoped[1];
    const declared = /declareDataScope\(\s*['"]([^'"]+)['"]/.exec(text);
    if (declared) return declared[1];
  }
  return null;
}

function heroRoles(scope, explicitRoles) {
  if (explicitRoles.length > 0) return explicitRoles;
  if (scope) return SCOPE_ROLE_FLOOR[scope] ?? [];
  return [];
}

function objectLevelHints(handler, sourceFile) {
  if (!handler) return [];
  const text = handler.getText(sourceFile);
  return OBJECT_LEVEL_HINTS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

function classify(route) {
  if (route.scope) return 'declared';
  if (route.middlewares.length === 0) return 'public';
  if (route.middlewares.some((text) => /requireAuth\(/.test(text))) return 'legacy-role';
  return 'legacy-custom';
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
        const args = node.arguments;
        const middlewareNodes = args.slice(1, -1);
        const middlewares = middlewareNodes.map((argument) => renderMiddleware(argument, sourceFile));
        const scope = readScope(middlewares);
        const roles = heroRoles(scope, readRoles(middlewares.join(' ')));
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        routes.push({
          method: node.expression.name.text.toUpperCase(),
          path: renderPath(args[0], sourceFile),
          middlewares,
          scope,
          roles,
          hints: objectLevelHints(args.at(-1), sourceFile),
          line: line + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return routes;
}

function escapeCell(value) {
  return String(value).replace(/\|/g, '\\|');
}

function inlineCode(value) {
  return `\`${String(value).replace(/`/g, '\\`')}\``;
}

function readInventoryTotal() {
  if (!fs.existsSync(ROUTE_INVENTORY)) return null;
  const match = /\*\*合计\*\*\s*\|\s*\*\*(\d+)\*\*/.exec(fs.readFileSync(ROUTE_INVENTORY, 'utf8'));
  return match ? Number(match[1]) : null;
}

function buildMarkdown(groups) {
  const allRoutes = groups.flatMap((group) => group.routes);
  const statusOf = (route) => classify(route);
  const totals = { total: allRoutes.length, declared: 0, public: 0, 'legacy-role': 0, 'legacy-custom': 0 };
  for (const route of allRoutes) totals[statusOf(route)] += 1;
  const unclassified = allRoutes.filter((route) => !statusOf(route)).length;

  const lines = [];
  lines.push('# 授权矩阵');
  lines.push('');
  lines.push('> 本文件由 `node scripts/gen-authz-inventory.mjs` 生成，请勿手工编辑。');
  lines.push(
    '> 扫描口径与 [route-inventory](./route-inventory.md) 一致：一个 `app.<method>(...)` 调用点算一个注册点。',
  );
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('| 状态 | 数量 | 说明 |');
  lines.push('| --- | ---: | --- |');
  lines.push(`| 已声明数据范围 | ${totals.declared} | \`requireScopedAuth\` / \`declareDataScope\` |`);
  lines.push(`| 公开（匿名） | ${totals.public} | 无认证中间件 |`);
  lines.push(`| 遗留：仅角色门禁 | ${totals['legacy-role']} | \`requireAuth(...)\`，未声明 scope（基线豁免） |`);
  lines.push(`| 遗留：自定义守卫 | ${totals['legacy-custom']} | 业务中间件，待人工评估 scope（基线豁免） |`);
  lines.push(`| 未分类 | ${unclassified} | 必须为 0 |`);
  lines.push(`| **合计注册点** | **${totals.total}** | 与 route-inventory 对齐 |`);
  lines.push('');

  for (const group of groups) {
    if (group.routes.length === 0) continue;
    lines.push(`## ${group.file}（${group.routes.length} 个）`);
    lines.push('');
    lines.push('| 方法 | 路径 | 认证中间件 | 角色下限 | 数据范围 | 对象级校验线索 | 状态 | 行 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | ---: |');
    for (const route of group.routes) {
      const middleware = route.middlewares.length
        ? route.middlewares.map((text) => inlineCode(escapeCell(text))).join(' + ')
        : '—（匿名）';
      const roles = route.roles.length ? inlineCode(route.roles.join(', ')) : '—';
      const scope = route.scope ? inlineCode(route.scope) : '—';
      const hints = route.hints.length ? route.hints.map((hint) => inlineCode(hint)).join(' + ') : '—';
      lines.push(
        `| ${route.method} | ${inlineCode(escapeCell(route.path))} | ${middleware} | ${roles} | ${scope} | ${hints} | ${statusOf(route)} | ${route.line} |`,
      );
    }
    lines.push('');
  }

  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

function buildBaseline(groups) {
  const legacy = [];
  let total = 0;
  for (const group of groups) {
    for (const route of group.routes) {
      total += 1;
      const status = classify(route);
      if (status === 'legacy-role' || status === 'legacy-custom') {
        legacy.push({ method: route.method, path: route.path, status });
      }
    }
  }
  const key = (entry) => `${entry.method} ${entry.path}`;
  const unique = Array.from(new Map(legacy.map((entry) => [key(entry), entry])).values()).sort((a, b) =>
    key(a).localeCompare(key(b)),
  );
  return (
    JSON.stringify(
      {
        generatedBy: 'scripts/gen-authz-inventory.mjs',
        note: 'P2-4 基线：存量未声明 scope 的路由。新增路由必须使用 requireScopedAuth 或 declareDataScope，否则测试失败。',
        totalRegistrationPoints: total,
        legacyRoutes: unique,
      },
      null,
      2,
    ) + '\n'
  );
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const groups = listRouteFiles().map((file) => ({
    file: relativeFile(file),
    routes: collectFromFile(file),
  }));

  const expectedTotal = readInventoryTotal();
  const actualTotal = groups.reduce((sum, group) => sum + group.routes.length, 0);
  if (expectedTotal !== null && expectedTotal !== actualTotal) {
    console.error(
      `[authz-inventory] 注册点数量与 route-inventory 不一致：清单 ${expectedTotal}，本次扫描 ${actualTotal}。` +
        '请先运行 node scripts/gen-route-inventory.mjs',
    );
    process.exitCode = 1;
    return;
  }

  const markdown = await prettier.format(buildMarkdown(groups), { parser: 'markdown' });
  const baseline = buildBaseline(groups);

  if (checkOnly) {
    const currentMd = fs.existsSync(OUTPUT_MD) ? fs.readFileSync(OUTPUT_MD, 'utf8') : '';
    const currentBaseline = fs.existsSync(OUTPUT_BASELINE) ? fs.readFileSync(OUTPUT_BASELINE, 'utf8') : '';
    if (currentMd !== markdown || currentBaseline !== baseline) {
      console.error('[authz-inventory] 产物已过期：请运行 node scripts/gen-authz-inventory.mjs');
      process.exitCode = 1;
      return;
    }
    console.log('[authz-inventory] 授权矩阵与基线均与代码一致。');
    return;
  }

  fs.mkdirSync(path.dirname(OUTPUT_MD), { recursive: true });
  fs.mkdirSync(path.dirname(OUTPUT_BASELINE), { recursive: true });
  fs.writeFileSync(OUTPUT_MD, markdown, 'utf8');
  fs.writeFileSync(OUTPUT_BASELINE, baseline, 'utf8');

  const legacyCount = JSON.parse(baseline).legacyRoutes.length;
  console.log(`[authz-inventory] 已写入 ${relativeFile(OUTPUT_MD)}`);
  console.log(`[authz-inventory] 已写入 ${relativeFile(OUTPUT_BASELINE)}`);
  console.log(`[authz-inventory] 注册点 ${actualTotal} 个，基线豁免 ${legacyCount} 个。`);
}

main().catch((error) => {
  console.error(`[authz-inventory] FATAL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
