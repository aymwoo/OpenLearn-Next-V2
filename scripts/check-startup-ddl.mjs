#!/usr/bin/env node
/**
 * 启动期 DDL 守卫（P5-1）。
 *
 * ## 为什么要守这个
 *
 * `server/bootstrap-db.ts` 曾在启动时用 `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE`
 * 直接改库。这类语句有三个问题，且都不会在开发机上暴露：
 *   1. **schema 有两个入口** —— `migrations/` 是 SSOT，启动 DDL 却能在迁移之外加列，
 *      `schema-golden.json` 描述的就不再是「代码期望的结构」；
 *   2. **不可回滚、不可追踪** —— 没有 `_migrations` 台账，出问题只能靠人回忆；
 *   3. **静默分叉** —— 老库因启动 DDL 有列、新库因迁移有列，两边「碰巧一致」，
 *      直到某天只跑迁移的环境缺列才炸。
 *
 * 本脚本把启动路径的**结构变更**（DDL）锁成白名单：白名单里没有的 DDL 一律失败。
 * P5-3 之后白名单为空 —— 启动路径只允许 DML（会话清理、课件自愈等）。
 *
 * ## 口径
 *
 * 只识别会对 schema 产生结构影响的语句，按「对象级」指纹比对（不比对整条 SQL），
 * 这样重排格式、改缩进不会误报，而换表/换列/换索引名一定会被抓到：
 *   - `CREATE [UNIQUE] TABLE|INDEX [IF NOT EXISTS] <name>` （含 TRIGGER）
 *   - `ALTER TABLE <table> ADD [COLUMN] <column>`
 *   - `DROP TABLE|INDEX [IF EXISTS] <name>`
 *
 * 退出码：0 = 与白名单一致；1 = 新增 DDL，或白名单条目已消失（白名单必须随代码收缩）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_FILE = (() => {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    // 被 vitest 等打包器加载时 import.meta.url 不是 file: URL；此时脚本只导出纯函数。
    return null;
  }
})();
const REPO_ROOT = MODULE_FILE ? path.resolve(path.dirname(MODULE_FILE), '..') : process.cwd();
const DEFAULT_FILE = path.join(REPO_ROOT, 'server/bootstrap-db.ts');

/**
 * 启动期 DDL 基线白名单。
 *
 * P5-1 先把当时存量 DDL 登记在此，让守卫能先落地；P5-3 把这些 DDL 搬进
 * `migrations/099_legacy_startup_schema_alignment.sql` 后收缩为 0。
 * 从今往后本数组**只允许变小**：加 DDL 请写迁移，不要往这里加。
 */
export const STARTUP_DDL_BASELINE = [
  // P5-1 登记存量（14 处），P5-3 迁移到 099 后已全部删除，白名单收缩为 0。
];

/** 去掉 JS 注释，避免把注释里举例的 CREATE TABLE 当成真实语句。 */
export function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

const PATTERNS = [
  {
    re: /\bCREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w.]*)/gi,
    key: (m) => `CREATE ${m[1].toUpperCase()} ${m[2]}`,
  },
  {
    re: /\bALTER\s+TABLE\s+([A-Za-z_][\w.]*)\s+ADD\s+(?:COLUMN\s+)?([A-Za-z_][\w]*)/gi,
    key: (m) => `ALTER TABLE ${m[1]} ADD COLUMN ${m[2]}`,
  },
  {
    re: /\bDROP\s+(TABLE|INDEX|TRIGGER)\s+(?:IF\s+EXISTS\s+)?([A-Za-z_][\w.]*)/gi,
    key: (m) => `DROP ${m[1].toUpperCase()} ${m[2]}`,
  },
];

/** 抽取源码里所有结构变更指纹（去重后排序，便于稳定比对）。 */
export function extractStartupDdl(source) {
  const text = stripJsComments(source);
  const found = new Set();
  for (const { re, key } of PATTERNS) {
    for (const match of text.matchAll(re)) {
      found.add(key(match));
    }
  }
  return [...found].sort();
}

/** 比对实际 DDL 与白名单：`added` 新增（禁止），`stale` 白名单过期（需收缩）。 */
export function diffStartupDdl(found, baseline) {
  const foundSet = new Set(found);
  const baselineSet = new Set(baseline);
  return {
    added: found.filter((key) => !baselineSet.has(key)),
    stale: baseline.filter((key) => !foundSet.has(key)).sort(),
  };
}

function main(argv) {
  const fileArgIndex = argv.findIndex((arg) => arg === '--file');
  const file = fileArgIndex >= 0 && argv[fileArgIndex + 1] ? path.resolve(argv[fileArgIndex + 1]) : DEFAULT_FILE;

  if (!fs.existsSync(file)) {
    console.error(`[startup-ddl] 找不到目标文件：${file}`);
    return 1;
  }

  const found = extractStartupDdl(fs.readFileSync(file, 'utf8'));

  if (argv.includes('--print')) {
    for (const key of found) console.log(key);
    return 0;
  }

  const { added, stale } = diffStartupDdl(found, STARTUP_DDL_BASELINE);
  if (added.length === 0 && stale.length === 0) {
    console.log(
      `[startup-ddl] 一致：${path.relative(REPO_ROOT, file)} 有 ${found.length} 处结构变更（白名单 ${STARTUP_DDL_BASELINE.length} 处）。`,
    );
    return 0;
  }

  if (added.length > 0) {
    console.error('[startup-ddl] 启动路径新增了 DDL（schema 只允许由 migrations/ 变更）：');
    for (const key of added) console.error(`  + ${key}`);
    console.error('  修法：把该结构变更写成 migrations/NNN_*.sql，并在启动路径删除对应 DDL。');
  }
  if (stale.length > 0) {
    console.error('[startup-ddl] 白名单里有已不存在的 DDL，请同步收缩 STARTUP_DDL_BASELINE：');
    for (const key of stale) console.error(`  - ${key}`);
  }
  return 1;
}

if (MODULE_FILE && process.argv[1] && path.resolve(process.argv[1]) === MODULE_FILE) {
  process.exit(main(process.argv.slice(2)));
}
