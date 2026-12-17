/**
 * 扩展槽位契约守卫（P4-2）。
 *
 * `docs/reference/extension-slot-inventory.md` 由 `scripts/gen-slot-inventory.mjs`
 * 生成。本测试只做一件事：`src/plugin-host/types.ts` 的 `ExtensionSlot` 与清单
 * 必须逐项一致 —— 新增/删除槽位而没重新生成清单时立即失败，避免第三方作者
 * 按「代码里有、文档里没有」的槽位接入后界面空白。
 *
 * 负向用例不修改真实源码：把一份「多了一个槽位」的源码文本喂给同一套解析/比对
 * 逻辑，断言它能报出差异。这样守卫生效，又不依赖测试执行顺序。
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..');
const TYPES_FILE = path.join(ROOT, 'src/plugin-host/types.ts');
const INVENTORY_FILE = path.join(ROOT, 'docs/reference/extension-slot-inventory.md');

function parseDeclaredSlots(sourceText: string): string[] {
  const source = ts.createSourceFile(TYPES_FILE, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const slots: string[] = [];
  source.forEachChild((node) => {
    if (!ts.isTypeAliasDeclaration(node) || node.name.text !== 'ExtensionSlot') return;
    if (!ts.isUnionTypeNode(node.type)) return;
    for (const member of node.type.types) {
      if (!ts.isLiteralTypeNode(member) || !ts.isStringLiteral(member.literal)) continue;
      if (!slots.includes(member.literal.text)) slots.push(member.literal.text);
    }
  });
  return slots;
}

interface InventoryRow {
  slot: string;
  type: string;
  consumer: string;
  version: string;
}

function parseInventory(markdown: string): InventoryRow[] {
  const rows: InventoryRow[] = [];
  for (const line of markdown.split('\n')) {
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 5 || !/^\d+$/.test(cells[0])) continue;
    const slot = /^`([^`]+)`$/.exec(cells[1])?.[1];
    if (!slot) continue;
    rows.push({ slot, type: cells[2], consumer: cells[3], version: cells[4] });
  }
  return rows;
}

function diffSlots(declared: string[], inventory: string[]): { missing: string[]; orphaned: string[] } {
  const declaredSet = new Set(declared);
  const inventorySet = new Set(inventory);
  return {
    missing: declared.filter((slot) => !inventorySet.has(slot)),
    orphaned: inventory.filter((slot) => !declaredSet.has(slot)),
  };
}

describe('扩展槽位契约（P4-2）', () => {
  const sourceText = fs.readFileSync(TYPES_FILE, 'utf8');
  const inventoryMarkdown = fs.readFileSync(INVENTORY_FILE, 'utf8');
  const declared = parseDeclaredSlots(sourceText);
  const rows = parseInventory(inventoryMarkdown);

  it('清单覆盖全部 ExtensionSlot，且没有多余条目', () => {
    const diff = diffSlots(
      declared,
      rows.map((row) => row.slot),
    );
    expect(diff.missing, '新增槽位必须运行 node scripts/gen-slot-inventory.mjs').toEqual([]);
    expect(diff.orphaned, '删除槽位后必须重新生成清单').toEqual([]);
    expect(declared.length).toBe(190);
    expect(rows.length).toBe(declared.length);
  });

  it('每一行都有类型、宿主消费点与引入版本', () => {
    for (const row of rows) {
      expect(row.type, `${row.slot} 缺少类型`).toMatch(/^(UI 渲染|声明式|待补消费点)$/);
      expect(row.consumer.length, `${row.slot} 缺少宿主消费点`).toBeGreaterThan(0);
      expect(row.version, `${row.slot} 缺少引入版本`).toMatch(/^(v?\d+\.\d+(?:\.\d+)?\*?)$/);
    }
  });

  it('故意新增未登记槽位时守卫失败', () => {
    const mutated = sourceText.replace(
      'export type ExtensionSlot =',
      "export type ExtensionSlot =\n  | 'p4.contract.probe'",
    );
    const mutatedSlots = parseDeclaredSlots(mutated);
    expect(mutatedSlots).toContain('p4.contract.probe');

    const diff = diffSlots(
      mutatedSlots,
      rows.map((row) => row.slot),
    );
    expect(diff.missing).toEqual(['p4.contract.probe']);
  });
});
