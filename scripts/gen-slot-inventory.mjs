#!/usr/bin/env node
/**
 * 扩展槽位清单生成器（P4-1）。
 *
 * 扫描 `src/plugin-host/types.ts` 的 `ExtensionSlot` 联合类型与
 * `packages/core/esm-loader/manifest-schema.ts` 的 manifest 声明，输出
 * `docs/reference/extension-slot-inventory.md`。清单回答四个问题：
 *
 *   1. 槽位叫什么（名称）；
 *   2. 是 UI 渲染槽还是声明式数据槽（类型）；
 *   3. 宿主在哪个文件消费它（宿主消费点）；
 *   4. 从哪个版本开始出现（引入版本）。
 *
 * 口径说明：
 * - 只统计 `ExtensionSlot` 的字符串字面量成员；`anchor:*` 是开放命名空间，
 *   不在固定槽位清单内（见 types.ts 的 `AnchorSlot`）。
 * - 消费点按「源码里出现该槽位的完整字面量」定位，优先展示
 *   `<ExtensionPointRenderer slot="...">` 的渲染点；声明式槽位展示服务端/注册表消费点。
 * - 引入版本优先读取成员行尾注释里的 `vX.Y.Z`；没有注释的历史槽位标记为
 *   `0.8.1*`，表示「在 0.8.1 的清单化工作中登记，历史引入版本未在源码标注」。
 *   不猜测版本，避免把推测写成事实。
 *
 * 用法：
 *   node scripts/gen-slot-inventory.mjs           # 写入清单
 *   node scripts/gen-slot-inventory.mjs --check   # 只校验清单是否最新（漂移退出码 1）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES_FILE = path.join(ROOT, 'src/plugin-host/types.ts');
const MANIFEST_SCHEMA_FILE = path.join(ROOT, 'packages/core/esm-loader/manifest-schema.ts');
const OUTPUT_FILE = path.join(ROOT, 'docs/reference/extension-slot-inventory.md');

/** 平台版本：未标注历史版本的槽位以此为登记版本。 */
const PLATFORM_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const CONSUMER_ROOTS = ['src', 'server', 'packages'];
const SKIP_SEGMENTS = ['node_modules', 'dist', '__tests__', '.tmp'];
const SKIP_FILES = new Set([
  'src/plugin-host/types.ts',
  'packages/core/esm-loader/manifest-schema.ts',
  'packages/plugin-sdk/generated.d.ts',
]);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_SEGMENTS.includes(entry.name)) continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function relative(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

/** 解析 ExtensionSlot 联合类型，保留源码顺序与行尾注释。 */
function readDeclaredSlots() {
  const text = fs.readFileSync(TYPES_FILE, 'utf8');
  const source = ts.createSourceFile(TYPES_FILE, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const slots = [];

  source.forEachChild((node) => {
    if (!ts.isTypeAliasDeclaration(node) || node.name.text !== 'ExtensionSlot') return;
    if (!ts.isUnionTypeNode(node.type)) return;
    for (const member of node.type.types) {
      if (!ts.isLiteralTypeNode(member) || !ts.isStringLiteral(member.literal)) continue;
      const literal = member.literal;
      const leading = ts.getLeadingCommentRanges(text, member.getFullStart()) ?? [];
      const trailing = ts.getTrailingCommentRanges(text, literal.getEnd()) ?? [];
      const comments = [...leading, ...trailing].map((range) => text.slice(range.pos, range.end)).join('\n');
      const version = /\bv(\d+\.\d+(?:\.\d+)?)\b/.exec(comments)?.[1] ?? null;
      const line = source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1;
      if (!slots.some((slot) => slot.name === literal.text)) {
        slots.push({ name: literal.text, version: version ? `v${version}` : null, line });
      }
    }
  });

  return slots;
}

/** manifest-schema.ts 里出现过的槽位键（仅用于汇总统计，不作为消费点）。 */
function readManifestKeys() {
  const text = fs.readFileSync(MANIFEST_SCHEMA_FILE, 'utf8');
  return new Set([...text.matchAll(/'([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)'\s*:/g)].map((match) => match[1]));
}

function findConsumers(slot) {
  const escaped = slot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const needles = [`'${slot}'`, `"${slot}"`, `\`${slot}\``];
  const attribute = new RegExp(`<ExtensionPointRenderer\\b[^>]*slot=(?:"${escaped}"|\\{'${escaped}'\\}|'${escaped}')`);
  const hits = [];

  for (const file of CONSUMER_FILES) {
    const rel = relative(file);
    if (SKIP_FILES.has(rel)) continue;
    const text = fileText.get(file);
    const attrMatch = attribute.exec(text);
    let index = attrMatch?.index ?? -1;
    if (index === -1) {
      for (const needle of needles) {
        const found = text.indexOf(needle);
        if (found !== -1 && (index === -1 || found < index)) index = found;
      }
    }
    if (index === -1) continue;
    const line = text.slice(0, index).split('\n').length;
    hits.push({ rel, line, rendered: Boolean(attrMatch) });
  }

  // 渲染点优先，其次按路径稳定排序。
  return hits.sort((a, b) => Number(b.rendered) - Number(a.rendered) || a.rel.localeCompare(b.rel));
}

function classify(slot, consumers) {
  if (consumers.some((consumer) => consumer.rendered)) return 'UI 渲染';
  if (consumers.length > 0) return '声明式';
  return '待补消费点';
}

function renderConsumers(consumers) {
  if (consumers.length === 0) return '未检出（历史遗留，待补消费点）';
  const shown = consumers.slice(0, 2).map((consumer) => `\`${consumer.rel}:${consumer.line}\``);
  const suffix = consumers.length > 2 ? ` 等 ${consumers.length} 处` : '';
  return `${shown.join('<br>')}${suffix}`;
}

const CONSUMER_FILES = CONSUMER_ROOTS.flatMap((root) => walk(path.join(ROOT, root)));
const fileText = new Map(CONSUMER_FILES.map((file) => [file, fs.readFileSync(file, 'utf8')]));

function buildMarkdown() {
  const declared = readDeclaredSlots();
  const manifestKeys = readManifestKeys();
  const rows = declared.map((slot) => {
    const consumers = findConsumers(slot.name);
    return {
      ...slot,
      consumers,
      type: classify(slot.name, consumers),
      manifestDeclared: manifestKeys.has(slot.name),
    };
  });

  const counts = {
    ui: rows.filter((row) => row.type === 'UI 渲染').length,
    declarative: rows.filter((row) => row.type === '声明式').length,
    missing: rows.filter((row) => row.type === '待补消费点').length,
    manifestDeclared: rows.filter((row) => row.manifestDeclared).length,
  };

  const lines = [];
  lines.push('# 扩展槽位清单');
  lines.push('');
  lines.push('> 本文件由 `node scripts/gen-slot-inventory.mjs` 生成，请勿手工编辑。');
  lines.push(
    '> 校验：`node scripts/gen-slot-inventory.mjs --check`（CI 与 `server/__tests__/plugin-slot-contract.test.ts` 共用本清单）。',
  );
  lines.push(
    '> 扫描口径：`src/plugin-host/types.ts` 的 `ExtensionSlot` 联合类型；`anchor:*` 是开放命名空间，不计入固定槽位。',
  );
  lines.push(
    '> 引入版本：优先取源码注释里的 `vX.Y.Z`；未标注的历史槽位记为 \`' +
      `${PLATFORM_VERSION}*\`（本次清单化登记，历史版本未在源码标注，未做推测）。`,
  );
  lines.push('> 变更规则（新增 / 废弃槽位）见 `docs/architecture/adr-003-extension-slot-freeze.md` 与贡献者指南 §6。');
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('| 项 | 数量 |');
  lines.push('| --- | ---: |');
  lines.push(`| 固定槽位总数 | **${rows.length}** |`);
  lines.push(`| UI 渲染槽 | ${counts.ui} |`);
  lines.push(`| 声明式数据槽 | ${counts.declarative} |`);
  lines.push(`| 待补消费点 | ${counts.missing} |`);
  lines.push(`| manifest 已声明 | ${counts.manifestDeclared} |`);
  lines.push('');
  lines.push('## 槽位明细');
  lines.push('');
  lines.push('| # | 槽位 | 类型 | 宿主消费点 | 引入版本 |');
  lines.push('| ---: | --- | --- | --- | --- |');
  rows.forEach((row, index) => {
    lines.push(
      `| ${index + 1} | \`${row.name}\` | ${row.type} | ${renderConsumers(row.consumers)} | ${
        row.version ?? `${PLATFORM_VERSION}*`
      } |`,
    );
  });

  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const markdown = await prettier.format(buildMarkdown(), { parser: 'markdown' });

  if (checkOnly) {
    const current = fs.existsSync(OUTPUT_FILE) ? fs.readFileSync(OUTPUT_FILE, 'utf8') : '';
    if (current !== markdown) {
      console.error('[slot-inventory] 清单已过期：请运行 node scripts/gen-slot-inventory.mjs');
      process.exitCode = 1;
      return;
    }
    console.log('[slot-inventory] 清单与代码一致。');
    return;
  }

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, markdown, 'utf8');
  console.log(`[slot-inventory] 已生成 ${relative(OUTPUT_FILE)}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
