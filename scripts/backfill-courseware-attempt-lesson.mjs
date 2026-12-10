#!/usr/bin/env node
// @ts-nocheck
/**
 * 课件旧链路 attempt 的课节归属回填（迁移 098 配套的一次性管理脚本）。
 *
 * 迁移 098 给 `courseware_attempt` 加了 `lesson_id`，并回填了「被迁移 085 的 Surface
 * 关联过」的行（deterministic）。剩下的存量行来自未走 LearningSurface 的旧课件
 * （html-applet / 导入课包），没有任何关联，只能按课堂时间推断：
 *
 *   学生所在班级（class_students）
 *     × 课堂会话 classroom_sessions(lesson_id, started_at, ended_at)
 *     × attempt.started_at 落在会话窗口内
 *
 * 只有在候选里**唯一**命中一节课时才写库；命中多节课记 ambiguous，不猜、不写。
 * 推断结果只是把旧数据尽量归位，宁可留着 NULL 让教师端按课节查询看不到，
 * 也不要把 A 课节的成绩记到 B 课节。
 *
 * 用法（默认 dry-run，只打印统计与样例）：
 *
 *   node scripts/backfill-courseware-attempt-lesson.mjs
 *   node scripts/backfill-courseware-attempt-lesson.mjs --apply
 *   node scripts/backfill-courseware-attempt-lesson.mjs --apply --limit 2000 --grace-hours 6
 *   node scripts/backfill-courseware-attempt-lesson.mjs --apply --uuid <courseware-uuid>
 *   node scripts/backfill-courseware-attempt-lesson.mjs --db /path/to/educational_os.db
 *
 * 目标库优先级：--db > OPENLEARN_DB_PATH > OPENLEARN_DATA_DIR/educational_os.db > 仓库内默认库。
 * dry-run 以只读方式打开，写错路径不会新建空库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_GRACE_HOURS = 4;
const SAMPLE_LIMIT = 5;

function readFlag(argv, name) {
  const idx = argv.indexOf(name);
  if (idx !== -1 && idx + 1 < argv.length) return argv[idx + 1];
  return undefined;
}

/**
 * 定位要回填的数据库。
 *
 * 不能直接复用 `scripts/site-backup.mjs` 的 `resolveDbPath()`：那个函数按站点部署
 * 的约定把「未配置时的默认目录」当作 `process.cwd()`，在仓库根目录直接跑会指向
 * `<repo>/educational_os.db` —— 一个不存在的路径。better-sqlite3 会顺手建出空文件，
 * 于是脚本报「还没有 lesson_id 列」，看起来像迁移没跑，实际上读的是另一个空库。
 *
 * 优先级与服务器保持一致（见 packages/core/db/backup-manager.ts 的 getDefaultDbPath）：
 *   --db <path> > OPENLEARN_DB_PATH > OPENLEARN_DATA_DIR/educational_os.db > 仓库内默认库
 */
export function resolveTargetDbPath(argv) {
  const flag = readFlag(argv, '--db');
  if (flag) return path.resolve(flag);
  const explicit = process.env.OPENLEARN_DB_PATH?.trim();
  if (explicit) return path.resolve(explicit);
  const dataDir = process.env.OPENLEARN_DATA_DIR?.trim();
  if (dataDir) return path.join(path.resolve(dataDir), 'educational_os.db');
  return path.join(REPO_ROOT, 'packages/core/db/educational_os.db');
}

function tableHasColumn(db, table, column) {
  try {
    return db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .some((col) => col.name === column);
  } catch {
    return false;
  }
}

function tableExists(db, table) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(table));
  } catch {
    return false;
  }
}

/** 读取学生所在班级（一个学生可能同时属于多个班）。 */
function studentClassIds(db, studentId) {
  try {
    const rows = db.prepare('SELECT class_id FROM class_students WHERE student_id = ?').all(studentId);
    return rows.map((row) => row.class_id).filter(Boolean);
  } catch {
    return [];
  }
}

/** 命中该 attempt 的课堂会话（按班级 × 时间窗）。 */
function candidateSessions(db, attemptStartedAt, classIds, graceMs) {
  if (!classIds.length) return [];
  const placeholders = classIds.map(() => '?').join(',');
  try {
    return db
      .prepare(
        `SELECT lesson_id, class_id, started_at, ended_at
           FROM classroom_sessions
          WHERE class_id IN (${placeholders})
            AND started_at IS NOT NULL
            AND started_at <= ?
            AND COALESCE(ended_at, started_at + ?) >= ?
          ORDER BY started_at DESC`,
      )
      .all(...classIds, attemptStartedAt, graceMs, attemptStartedAt);
  } catch {
    // classroom_sessions 尚未迁移（极老库）时退化为「无候选」
    return [];
  }
}

/**
 * 计算归属。
 *
 * 返回 `{ lessonId, reason, candidates }`：
 *   - `reason = 'attributed'`：窗口内唯一一节课；
 *   - `reason = 'ambiguous'`：命中了多节课，不写；
 *   - `reason = 'unattributed'`：没有任何窗口命中。
 */
export function resolveAttemptLesson(db, attempt, options = {}) {
  const graceMs = (options.graceHours ?? DEFAULT_GRACE_HOURS) * 60 * 60 * 1000;
  if (attempt.lesson_id) return { lessonId: attempt.lesson_id, reason: 'already' };
  if (!attempt.student_id || !attempt.started_at) return { lessonId: null, reason: 'unattributed', candidates: [] };

  const classIds = studentClassIds(db, attempt.student_id);
  const sessions = candidateSessions(db, attempt.started_at, classIds, graceMs);
  const lessons = [...new Set(sessions.map((session) => session.lesson_id).filter(Boolean))];
  if (lessons.length === 1) return { lessonId: lessons[0], reason: 'attributed', candidates: lessons };
  if (lessons.length > 1) return { lessonId: null, reason: 'ambiguous', candidates: lessons };
  return { lessonId: null, reason: 'unattributed', candidates: [] };
}

function main(argv) {
  const apply = argv.includes('--apply');
  const limit = Number(readFlag(argv, '--limit')) || 5000;
  const graceHours = Number(readFlag(argv, '--grace-hours')) || DEFAULT_GRACE_HOURS;
  const uuidFilter = readFlag(argv, '--uuid');

  const dbPath = resolveTargetDbPath(argv);
  // fileMustExist：路径写错时直接报错，绝不在错误位置新建一个空库
  if (!fs.existsSync(dbPath)) {
    throw new Error(`数据库不存在：${dbPath}。用 --db <路径> 或 OPENLEARN_DB_PATH 指向真正的库文件。`);
  }
  const db = new Database(dbPath, { readonly: !apply, fileMustExist: true });
  db.pragma('busy_timeout = 5000');

  console.log(`[backfill] 目标数据库：${dbPath}`);

  if (!tableExists(db, 'courseware') || !tableExists(db, 'courseware_attempt')) {
    db.close();
    throw new Error(
      `这个库里没有 courseware / courseware_attempt 表（${dbPath}）。八成指向了空库或别的服务库，先确认路径。`,
    );
  }

  if (!tableHasColumn(db, 'courseware_attempt', 'lesson_id')) {
    db.close();
    throw new Error('courseware_attempt 还没有 lesson_id 列。请先把服务升级到包含迁移 098 的版本并成功启动一次。');
  }

  const rows = uuidFilter
    ? db
        .prepare(
          `SELECT a.id, a.student_id, a.started_at, a.lesson_id, cw.uuid AS courseware_uuid
             FROM courseware_attempt a
             JOIN courseware cw ON cw.id = a.courseware_id
            WHERE a.lesson_id IS NULL AND cw.uuid = ?
            ORDER BY a.started_at ASC
            LIMIT ?`,
        )
        .all(uuidFilter, limit)
    : db
        .prepare(
          `SELECT a.id, a.student_id, a.started_at, a.lesson_id, cw.uuid AS courseware_uuid
             FROM courseware_attempt a
             JOIN courseware cw ON cw.id = a.courseware_id
            WHERE a.lesson_id IS NULL
            ORDER BY a.started_at ASC
            LIMIT ?`,
        )
        .all(limit);

  const stats = { scanned: rows.length, attributed: 0, ambiguous: 0, unattributed: 0 };
  const samples = { attributed: [], ambiguous: [], unattributed: [] };
  const update = db.prepare('UPDATE courseware_attempt SET lesson_id = ? WHERE id = ? AND lesson_id IS NULL');

  for (const attempt of rows) {
    const resolved = resolveAttemptLesson(db, attempt, { graceHours });
    if (resolved.reason === 'already') continue;
    stats[resolved.reason] += 1;
    if (samples[resolved.reason] && samples[resolved.reason].length < SAMPLE_LIMIT) {
      samples[resolved.reason].push({
        attemptId: attempt.id,
        studentId: attempt.student_id,
        coursewareUuid: attempt.courseware_uuid,
        startedAt: attempt.started_at,
        lessonId: resolved.lessonId ?? undefined,
        candidates: resolved.candidates ?? undefined,
      });
    }
    if (resolved.lessonId && apply) update.run(resolved.lessonId, attempt.id);
  }

  console.log(`[backfill] 模式：${apply ? 'APPLY（会写库）' : 'DRY-RUN（不写库）'}，窗口宽限 ${graceHours}h`);
  console.log(
    `[backfill] 扫描 ${stats.scanned} 行：可归属 ${stats.attributed} · 多课节候选 ${stats.ambiguous} · 无候选 ${stats.unattributed}`,
  );
  for (const [reason, list] of Object.entries(samples)) {
    if (!list.length) continue;
    console.log(`[backfill] ${reason} 样例：`);
    for (const item of list) console.log('  ', JSON.stringify(item));
  }
  if (!apply && stats.attributed > 0) {
    console.log('[backfill] 以上为 dry-run 结果，加 --apply 才会写库。');
  }
  db.close();
}

if (process.argv[1] && process.argv[1].endsWith('backfill-courseware-attempt-lesson.mjs')) {
  main(process.argv.slice(2));
}
