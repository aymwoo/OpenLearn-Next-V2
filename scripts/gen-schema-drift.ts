/**
 * gen-schema-drift.ts — 生成「实际库多余表」报告（P5-6，`pnpm db:schema-drift`）。
 *
 * 金样（`migrations/schema-golden.json`）只描述「代码期望存在的结构」，
 * 启动期校验也只查**缺表/缺列**。反向的「库里有、代码里没有」此前完全没有出口：
 * 一张早期功能遗留的表可以永久占着备份体积、干扰容量判断，而没有任何报告。
 *
 * 本脚本对比一份真实库与金样，把多余表写成 `docs/ops/schema-drift.md`：
 *   - 默认读 `OPENLEARN_DB_PATH`，否则 `packages/core/db/educational_os.db`；
 *   - 只读打开（`readonly`），不会改动目标库；
 *   - 目标库不存在时退化为「空库跑完全部迁移」的基线模式，此时多余表必然为 0，
 *     报告会显式标注数据源，避免被误读成「生产库没有遗留表」。
 *
 * 结构变更请改 `migrations/`：本脚本只观测，不修复。
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import * as prettier from 'prettier';
import { getDefaultMigrationsDir, loadMigrationsFromDirectory, runMigrations } from '../packages/core/db/migrator.js';
import { findExtraTables, loadSchemaGolden, type SchemaExtraTable } from '../packages/core/db/schema-golden.js';

// 迁移器会尝试建 pre_migration 快照；报告生成不该留下快照文件。
process.env.VITEST = '1';

const OUT_PATH = path.resolve('docs/ops/schema-drift.md');

function resolveDatabasePath(): string | null {
  const explicit = process.argv[2] || process.env.OPENLEARN_DB_PATH;
  const candidate = explicit ? path.resolve(explicit) : path.resolve('packages/core/db/educational_os.db');
  return fs.existsSync(candidate) ? candidate : null;
}

function rowCount(db: Database.Database, table: string): number | null {
  try {
    return (db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}"`).get() as { n: number }).n;
  } catch {
    return null;
  }
}

function classify(table: string): '插件私有' | '历史遗留候选' {
  return table.startsWith('plugin_') ? '插件私有' : '历史遗留候选';
}

function buildMarkdown(input: {
  dbPath: string | null;
  goldenTables: number;
  actualTables: number;
  extras: SchemaExtraTable[];
  rows: Map<string, number | null>;
}): string {
  const { dbPath, goldenTables, actualTables, extras, rows } = input;
  const legacy = extras.filter((item) => classify(item.table) === '历史遗留候选');
  const pluginOwned = extras.filter((item) => classify(item.table) === '插件私有');

  const lines: string[] = [];
  lines.push('# Schema 漂移报告（多余表）');
  lines.push('');
  lines.push('> 本文件由 `pnpm db:schema-drift` 生成，请勿手工编辑。');
  lines.push('>');
  lines.push('> 口径：对比**真实库**与 `migrations/schema-golden.json`（空库跑完全部迁移的结构）。');
  lines.push('> 只报告「库里有、金样没有」的表 —— 缺表/缺列由启动期 `assertSchemaMatchesGolden` 直接拒绝服务。');
  lines.push('> **不阻断启动**：插件运行时自建表、扩展期过渡表都合法存在，这里只要求它们可见。');
  lines.push('');
  lines.push('## 数据源');
  lines.push('');
  if (dbPath) {
    lines.push(`- 数据库：\`${path.relative(process.cwd(), dbPath)}\`（只读打开）`);
  } else {
    lines.push('- 数据库：**基线模式** —— 未找到真实库文件，改为「空库跑完全部迁移」的结构。');
    lines.push('  此模式下多余表必然为 0，不能据此判断生产库没有遗留表。');
    lines.push('  指定真实库：`pnpm db:schema-drift <db-path>` 或设置 `OPENLEARN_DB_PATH`。');
  }
  lines.push(`- 金样表数：${goldenTables}`);
  lines.push(`- 实际表数：${actualTables}`);
  lines.push(`- 多余表数：${extras.length}（历史遗留候选 ${legacy.length} / 插件私有 ${pluginOwned.length}）`);
  lines.push('');
  lines.push('## 多余表清单');
  lines.push('');
  if (extras.length === 0) {
    lines.push('无。实际库结构与金样完全一致（或仅多出 `_` 前缀的内部台账表）。');
  } else {
    lines.push('| 表 | 列数 | 行数 | 归类 | 列清单 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const item of extras) {
      const count = rows.get(item.table);
      lines.push(
        `| \`${item.table}\` | ${item.columns.length} | ${count ?? '—'} | ${classify(item.table)} | ${item.columns
          .map((column) => `\`${column}\``)
          .join(', ')} |`,
      );
    }
    lines.push('');
    lines.push('## 处置');
    lines.push('');
    lines.push(
      `- **插件私有**（\`plugin_*\`）：由插件自己建表/清理，平台不介入；插件卸载后残留见 \`plugin_orphan_data\` 登记表。`,
    );
    lines.push('- **历史遗留候选**：逐表给出 owner / 读写方 / 下线条件，结论登记在 [遗留表清单](legacy-tables.md)；');
    lines.push('  确认无读写后，用一条新迁移 `DROP TABLE`（走正常迁移链，不要手工删库）。');
  }
  lines.push('');
  lines.push('## 复核命令');
  lines.push('');
  lines.push('```bash');
  lines.push('pnpm db:schema-drift              # 默认读 packages/core/db/educational_os.db');
  lines.push('pnpm db:schema-drift /path/to.db  # 指定库文件');
  lines.push('pnpm db:gen-golden                # 改了 migrations/ 后重生成金样');
  lines.push('```');
  return lines.join('\n') + '\n';
}

async function main(): Promise<void> {
  const migrationsDir = getDefaultMigrationsDir();
  const golden = loadSchemaGolden(migrationsDir);
  const dbPath = resolveDatabasePath();

  const db = dbPath ? new Database(dbPath, { readonly: true, fileMustExist: true }) : new Database(':memory:');

  try {
    if (!dbPath) {
      runMigrations(db, loadMigrationsFromDirectory(migrationsDir));
    }
    // 报告要完整可见：这里不排除 plugin_*，交给 markdown 分桶。
    const extras = findExtraTables(db, golden, { ignorePrefixes: [] });
    const rows = new Map<string, number | null>();
    for (const item of extras) rows.set(item.table, rowCount(db, item.table));

    const actualTables = (
      db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get() as {
        n: number;
      }
    ).n;

    const markdown = buildMarkdown({
      dbPath,
      goldenTables: Object.keys(golden.tables).length,
      actualTables,
      extras,
      rows,
    });
    const prettierConfig = await prettier.resolveConfig(OUT_PATH);
    const formatted = await prettier.format(markdown, { ...prettierConfig, parser: 'markdown' });
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, formatted);
    console.log(
      `[schema-drift] OK: 多余表 ${extras.length} 张（金样 ${Object.keys(golden.tables).length} / 实际 ${actualTables}）→ ${OUT_PATH}`,
    );
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('[schema-drift] FATAL:', err);
  process.exit(1);
});
