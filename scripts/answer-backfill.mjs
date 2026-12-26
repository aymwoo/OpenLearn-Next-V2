#!/usr/bin/env node
// @ts-nocheck
/**
 * 统一答题通道 · 历史活动绑定回填（阶段 2，默认 dry-run）。
 *
 * 只做一件事：把旧通道里已经存在的「可作答对象」登记成 `answer_activities` 绑定，
 * 让阶段 3 切读/对账时新表能认出「这条旧 poll / 一轮通票 / 这道白板题」。
 *
 * 本阶段**不回填 sessions / responses**：
 *   - 影子双写从开关打开那一刻开始，历史作答只有旧表有；
 *   - 直接伪造历史应答会掩盖真实差异，也会让 `reconcile` 失去意义；
 *   - 历史作答的数据迁移由阶段 3 的 `scripts/answer-reconcile.mjs --apply` 负责
 *     （按旧表逐行幂等补写 sessions/responses，空 `student_id` 跳过，不伪造匿名键）。
 * 因此回填后跑 reconcile，历史行会如实报 `missing_in_unified`，这是预期结果。
 *
 * 用法（默认 dry-run，只打印计划与样例，不写库）：
 *
 *   node scripts/answer-backfill.mjs
 *   node scripts/answer-backfill.mjs --apply
 *   node scripts/answer-backfill.mjs --apply --source poll --lesson les_123
 *   node scripts/answer-backfill.mjs --db /path/to/educational_os.db
 *
 * 目标库优先级：--db > OPENLEARN_DB_PATH > OPENLEARN_DATA_DIR/educational_os.db > 仓库内默认库。
 * dry-run 以只读方式打开，写错路径不会新建空库。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE_LIMIT = 5;
const SOURCES = ['poll', 'exit_ticket', 'whiteboard_quiz'];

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

function tableExists(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(table));
}

function parseQuestion(raw) {
  if (!raw) return '';
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') {
      if (typeof data.question === 'string') return data.question.trim().slice(0, 200);
      if (typeof data.title === 'string') return data.title.trim().slice(0, 200);
    }
  } catch {
    /* 坏行忽略 */
  }
  return '';
}

/** 收集三类来源的待登记绑定（只读查询，不写库）。 */
function collectBindings(db, options) {
  const bindings = [];
  const lessonFilter = options.lessonId ? ' AND lesson_id = ?' : '';
  const lessonArgs = options.lessonId ? [options.lessonId] : [];

  if (options.sources.includes('poll') && tableExists(db, 'classroom_quick_polls')) {
    const rows = db
      .prepare(
        `SELECT id AS source_id, lesson_id, session_id, title, question_type, correct_option, status, created_at
           FROM classroom_quick_polls
          WHERE 1=1${lessonFilter}
          ORDER BY created_at ASC`,
      )
      .all(...lessonArgs);
    for (const row of rows) {
      const hasAnswerKey = Boolean(row.correct_option);
      bindings.push({
        sourceType: 'poll',
        sourceId: String(row.source_id),
        adapter: 'poll',
        lessonId: row.lesson_id ?? null,
        classId: null,
        classroomSessionId: row.session_id ?? null,
        title: (row.title || '').trim() || '极速投票',
        status: String(row.status).toUpperCase() === 'ACTIVE' ? 'open' : 'closed',
        gradingPolicy: hasAnswerKey ? 'auto' : 'none',
        submitPolicy: 'replace',
        revealPolicy: {},
        config: { questionType: row.question_type ?? null, backfilled: true },
        createdAt: Number(row.created_at) || Date.now(),
      });
    }
  }

  if (options.sources.includes('exit_ticket') && tableExists(db, 'classroom_exit_tickets')) {
    const rows = db
      .prepare(
        `SELECT t.session_id, MAX(t.lesson_id) AS lesson_id, MAX(cs.class_id) AS class_id,
                MIN(t.created_at) AS created_at
           FROM classroom_exit_tickets t
           LEFT JOIN classroom_sessions cs ON cs.id = t.session_id
          WHERE 1=1${options.lessonId ? ' AND t.lesson_id = ?' : ''}
          GROUP BY t.session_id
          ORDER BY MIN(t.created_at) ASC`,
      )
      .all(...lessonArgs);
    for (const row of rows) {
      bindings.push({
        sourceType: 'exit_ticket',
        sourceId: String(row.session_id),
        adapter: 'exit_ticket',
        lessonId: row.lesson_id ?? null,
        classId: row.class_id ?? null,
        classroomSessionId: String(row.session_id),
        title: '结课通票',
        status: 'closed',
        gradingPolicy: 'auto',
        submitPolicy: 'replace',
        revealPolicy: {},
        config: { backfilled: true },
        createdAt: Number(row.created_at) || Date.now(),
      });
    }
  }

  if (options.sources.includes('whiteboard_quiz') && tableExists(db, 'lesson_quiz_submissions')) {
    const rows = db
      .prepare(
        `SELECT q.element_id AS source_id, q.lesson_id, MIN(q.submitted_at) AS created_at, MAX(w.data) AS data
           FROM lesson_quiz_submissions q
           LEFT JOIN whiteboard_elements w ON w.id = q.element_id AND w.lesson_id = q.lesson_id
          WHERE 1=1${options.lessonId ? ' AND q.lesson_id = ?' : ''}
          GROUP BY q.element_id, q.lesson_id
          ORDER BY MIN(q.submitted_at) ASC`,
      )
      .all(...lessonArgs);
    for (const row of rows) {
      const question = parseQuestion(row.data);
      bindings.push({
        sourceType: 'whiteboard_quiz',
        sourceId: String(row.source_id),
        adapter: 'quiz',
        lessonId: row.lesson_id ?? null,
        classId: null,
        classroomSessionId: null,
        title: question || '白板随堂测',
        status: 'closed',
        gradingPolicy: 'auto',
        submitPolicy: 'first_wins',
        revealPolicy: { afterSubmit: 'answer_index', analysis: true },
        config: { question, backfilled: true },
        createdAt: Number(row.created_at) || Date.now(),
      });
    }
  }

  return bindings;
}

function insertBindings(db, bindings) {
  const insert = db.prepare(
    `INSERT INTO answer_activities
       (id, source_type, source_id, adapter, mode, lesson_id, class_id, classroom_session_id, run_id,
        title, status, identity_mode, grading_policy, submit_policy, reveal_policy_json, config_json,
        plugin_id, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'authoritative', ?, ?, ?, NULL, ?, ?, 'named', ?, ?, ?, ?, NULL, NULL, ?, ?)
     ON CONFLICT(source_type, source_id) DO NOTHING`,
  );
  const run = db.transaction(() => {
    let inserted = 0;
    for (const binding of bindings) {
      const now = Date.now();
      const result = insert.run(
        `aa_${crypto.randomUUID()}`,
        binding.sourceType,
        binding.sourceId,
        binding.adapter,
        binding.lessonId,
        binding.classId,
        binding.classroomSessionId,
        binding.title,
        binding.status,
        binding.gradingPolicy,
        binding.submitPolicy,
        JSON.stringify(binding.revealPolicy),
        JSON.stringify(binding.config),
        binding.createdAt,
        now,
      );
      inserted += result.changes;
    }
    return inserted;
  });
  return run();
}

function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const sourceFlag = readFlag(argv, '--source');
  const sources = sourceFlag
    ? sourceFlag
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : SOURCES;
  const unknown = sources.filter((source) => !SOURCES.includes(source));
  if (unknown.length) {
    console.error(`未知来源：${unknown.join(', ')}（可选：${SOURCES.join(' / ')}）`);
    process.exit(1);
  }

  const dbPath = resolveTargetDbPath(argv);
  if (!fs.existsSync(dbPath)) {
    console.error(`数据库不存在：${dbPath}`);
    process.exit(1);
  }

  const db = new Database(dbPath, { readonly: !apply });
  try {
    if (!tableExists(db, 'answer_activities')) {
      console.error('缺少 answer_activities：请先执行 migrations/101_answer_channel.sql（pnpm dev 会自动跑迁移）');
      process.exit(1);
    }

    const bindings = collectBindings(db, { sources, lessonId: readFlag(argv, '--lesson') });
    console.log(`库：${dbPath}`);
    console.log(`模式：${apply ? 'APPLY（会写库）' : 'DRY-RUN（只读）'}`);
    console.log(`来源：${sources.join(', ')}`);
    console.log(`待登记绑定：${bindings.length}`);
    for (const binding of bindings.slice(0, SAMPLE_LIMIT)) {
      console.log(
        `  - ${binding.sourceType} ${binding.sourceId} | ${binding.title} | lesson=${binding.lessonId ?? '-'} | status=${binding.status}`,
      );
    }
    if (bindings.length > SAMPLE_LIMIT) console.log(`  … 其余 ${bindings.length - SAMPLE_LIMIT} 条省略`);

    if (!apply) {
      console.log('未写库。确认后加 --apply 执行；本脚本可重复执行（唯一键去重）。');
      return;
    }
    const inserted = insertBindings(db, bindings);
    console.log(`已写入 ${inserted} 条新绑定（已存在的绑定跳过）。`);
  } finally {
    db.close();
  }
}

main();
