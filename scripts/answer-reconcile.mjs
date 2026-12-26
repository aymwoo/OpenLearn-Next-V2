#!/usr/bin/env node
// @ts-nocheck
/**
 * 统一答题通道 · 影子双写对账脚本（阶段 2）。
 *
 * 直接复用服务端 `reconcileAnswerChannel`，保证「脚本结果 == 管理端端点结果」，
 * 不在此处复制一份比较逻辑（避免口径漂移）。因为要加载 TS 服务，
 * 必须用 tsx 运行（仓库已有 tsx 依赖）：
 *
 *   npx tsx scripts/answer-reconcile.mjs --source poll
 *   npx tsx scripts/answer-reconcile.mjs --source exit_ticket --lesson les_123
 *   npx tsx scripts/answer-reconcile.mjs --source whiteboard_quiz --source-id el_1 --json
 *   npx tsx scripts/answer-reconcile.mjs --source poll --fail-on-diff
 *   npx tsx scripts/answer-reconcile.mjs --source poll --apply   # 先补历史 sessions/responses 再对账
 *
 * 退出码：0 = 无差异（或未加 --fail-on-diff）；1 = 有差异且要求失败；2 = 参数/环境错误。
 * 目标库优先级：--db > OPENLEARN_DB_PATH > OPENLEARN_DATA_DIR/educational_os.db > 仓库内默认库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ANSWER_RECONCILE_SOURCES, reconcileAnswerChannel } from '../server/services/answer/answer-reconcile.js';
import { backfillAnswerChannel } from '../server/services/answer/answer-backfill.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readFlag(argv, name) {
  const idx = argv.indexOf(name);
  if (idx !== -1 && idx + 1 < argv.length) return argv[idx + 1];
  return undefined;
}

function resolveTargetDbPath(argv) {
  const flag = readFlag(argv, '--db');
  if (flag) return path.resolve(flag);
  const explicit = process.env.OPENLEARN_DB_PATH?.trim();
  if (explicit) return path.resolve(explicit);
  const dataDir = process.env.OPENLEARN_DATA_DIR?.trim();
  if (dataDir) return path.join(path.resolve(dataDir), 'educational_os.db');
  return path.join(REPO_ROOT, 'packages/core/db/educational_os.db');
}

function main() {
  const argv = process.argv.slice(2);
  const source = readFlag(argv, '--source');
  if (!source || !ANSWER_RECONCILE_SOURCES.includes(source)) {
    console.error(`--source 必须是 ${ANSWER_RECONCILE_SOURCES.join(' / ')} 之一`);
    process.exit(2);
  }

  const dbPath = resolveTargetDbPath(argv);
  if (!fs.existsSync(dbPath)) {
    console.error(`数据库不存在：${dbPath}`);
    process.exit(2);
  }

  const db = new Database(dbPath, { readonly: !argv.includes('--apply') });
  const options = {
    source,
    lessonId: readFlag(argv, '--lesson') ?? null,
    sourceId: readFlag(argv, '--source-id') ?? null,
    limit: Number(readFlag(argv, '--limit')) || undefined,
  };
  let backfill = null;
  let report;
  try {
    if (argv.includes('--apply')) {
      backfill = backfillAnswerChannel(db, options);
    }
    report = reconcileAnswerChannel(db, options);
  } finally {
    db.close();
  }

  if (backfill) {
    console.log(
      `补数：旧对象 ${backfill.activities} 个，写入会话 ${backfill.sessions} 条，跳过 ${backfill.skipped.length} 条`,
    );
    for (const skip of backfill.skipped.slice(0, 10)) {
      console.log(
        `  - 跳过 ${skip.sourceId}${skip.studentId ? ` student=${skip.studentId}` : ''} reason=${skip.reason}${
          skip.detail ? ` (${skip.detail})` : ''
        }`,
      );
    }
  }

  if (argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`库：${dbPath}`);
    console.log(`来源：${report.source}  lesson=${report.lessonId ?? '-'}  sourceId=${report.sourceId ?? '-'}`);
    console.log(`旧表行数：${report.legacyCount}  新表会话数：${report.unifiedCount}  逐条一致：${report.matched}`);
    console.log(`差异：${report.differences.length}${report.truncated ? '（已截断）' : ''}`);
    for (const diff of report.differences.slice(0, 20)) {
      console.log(
        `  - ${diff.kind} ${diff.sourceId}${diff.studentId ? ` student=${diff.studentId}` : ''}${
          diff.field ? ` field=${diff.field}` : ''
        } legacy=${JSON.stringify(diff.legacy ?? null)} unified=${JSON.stringify(diff.unified ?? null)}`,
      );
    }
    if (report.differences.length > 20)
      console.log(`  … 其余 ${report.differences.length - 20} 条省略（--json 看全量）`);
  }

  if (argv.includes('--fail-on-diff') && (report.differences.length > 0 || report.matched !== report.legacyCount)) {
    process.exit(1);
  }
}

main();
