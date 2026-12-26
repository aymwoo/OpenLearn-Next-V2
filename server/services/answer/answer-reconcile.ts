/**
 * 统一答题通道 · 影子双写对账（阶段 2）。
 *
 * 对账口径：**旧表是事实源**，逐条比对新表是否忠实镜像了旧行。
 * 阶段 2 只覆盖投票 / 结课通票 / 白板随堂测三条通道，且只比较「已被镜像的字段」：
 *
 * | 来源 | 旧表 | 新表 |
 * |------|------|------|
 * | poll | `classroom_poll_votes(student_id, selected_option)` | `answer_sessions.student_id` + `answer_responses.item_key` |
 * | exit_ticket | `classroom_exit_tickets(...)` | core/challenge 两条 response + session.score |
 * | whiteboard_quiz | `lesson_quiz_submissions(...)` | session.score / `answer_responses.response_json.answer` |
 *
 * 差异类型：
 * - `activity_missing`：旧行存在但新表连活动绑定都没有（开关曾经关闭 / 镜像失败）；
 * - `missing_in_unified`：有活动、但没有该学生的会话/响应；
 * - `extra_in_unified`：新表有、旧表没有的会话（双写产生孤儿行）；
 * - `value_mismatch`：同一字段两侧值不同；
 * - `count_mismatch`：聚合数量不一致（分布/提交数）。
 *
 * 只读：不修复任何数据。孤儿行清理是阶段 3 的 `reconcile --apply` 范畴。
 */
import type Database from 'better-sqlite3';
import type { AnswerActivityDto } from '../../../packages/core/answer-contract/index.js';
import { getAnswerActivityBySource } from './answer-service.js';
import { recordAnswerShadowDiff } from './answer-metrics.js';

export type AnswerReconcileSource = 'poll' | 'exit_ticket' | 'whiteboard_quiz';

export const ANSWER_RECONCILE_SOURCES: readonly AnswerReconcileSource[] = ['poll', 'exit_ticket', 'whiteboard_quiz'];

export function isAnswerReconcileSource(value: string): value is AnswerReconcileSource {
  return (ANSWER_RECONCILE_SOURCES as readonly string[]).includes(value);
}

export interface AnswerReconcileOptions {
  source: AnswerReconcileSource;
  lessonId?: string | null;
  /** 旧通道主键：pollId / classroomSessionId / elementId。 */
  sourceId?: string | null;
  /** 差异明细上限，默认 200（超出只统计不展开）。 */
  limit?: number;
}

export type AnswerReconcileDiffKind =
  'activity_missing' | 'missing_in_unified' | 'extra_in_unified' | 'value_mismatch' | 'count_mismatch';

export interface AnswerReconcileDiff {
  kind: AnswerReconcileDiffKind;
  sourceId: string;
  studentId?: string;
  field?: string;
  legacy?: unknown;
  unified?: unknown;
}

export interface AnswerReconcileReport {
  source: AnswerReconcileSource;
  lessonId: string | null;
  sourceId: string | null;
  generatedAt: number;
  legacyCount: number;
  unifiedCount: number;
  matched: number;
  differences: AnswerReconcileDiff[];
  truncated: boolean;
}

interface UnifiedSessionRow {
  student_id: string | null;
  response_json: string | null;
  item_key: string | null;
  score: number | null;
  is_correct: number | null;
  feedback: string | null;
}

interface MutableReport {
  report: AnswerReconcileReport;
  limit: number;
}

function pushDiff(ctx: MutableReport, diff: AnswerReconcileDiff): void {
  ctx.report.differences.push(diff);
  // 指标按 source + kind 计数；只统计未截断的样本（limit 之外的差异仅计入 truncated）。
  recordAnswerShadowDiff(ctx.report.source, diff.kind);
}

/** 差异明细达到上限后仍继续计数，但不再展开（避免大课表把响应撑爆）。 */
function canPush(ctx: MutableReport): boolean {
  if (ctx.report.differences.length >= ctx.limit) {
    ctx.report.truncated = true;
    return false;
  }
  return true;
}

function canonical(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* 坏行按空对象处理：对账会报 value_mismatch，而不是让整个报告失败 */
  }
  return {};
}

function loadUnifiedSessions(db: Database.Database, activity: AnswerActivityDto): Map<string, UnifiedSessionRow[]> {
  const rows = db
    .prepare(
      `SELECT s.student_id, s.score, r.item_key, r.response_json, r.is_correct, r.feedback
         FROM answer_sessions s
         LEFT JOIN answer_responses r ON r.session_id = s.id
        WHERE s.activity_id = ? AND s.status IN ('submitted','graded','released')
        ORDER BY s.student_id ASC, r.item_key ASC`,
    )
    .all(activity.id) as UnifiedSessionRow[];

  const byStudent = new Map<string, UnifiedSessionRow[]>();
  for (const row of rows) {
    const studentId = row.student_id ?? '';
    const bucket = byStudent.get(studentId);
    if (bucket) bucket.push(row);
    else byStudent.set(studentId, [row]);
  }
  return byStudent;
}

function compareValue(
  ctx: MutableReport,
  sourceId: string,
  studentId: string,
  field: string,
  legacy: unknown,
  unified: unknown,
): boolean {
  if (canonical(legacy) === canonical(unified)) return true;
  if (canPush(ctx)) {
    pushDiff(ctx, {
      kind: 'value_mismatch',
      sourceId,
      studentId,
      field,
      legacy: legacy ?? null,
      unified: unified ?? null,
    });
  }
  return false;
}

// ── 投票 ────────────────────────────────────────────────────────────

function reconcilePoll(db: Database.Database, opts: AnswerReconcileOptions, ctx: MutableReport): void {
  const where = ['1=1'];
  const args: unknown[] = [];
  if (opts.lessonId) {
    where.push('p.lesson_id = ?');
    args.push(opts.lessonId);
  }
  if (opts.sourceId) {
    where.push('p.id = ?');
    args.push(opts.sourceId);
  }

  const polls = db.prepare(`SELECT p.id FROM classroom_quick_polls p WHERE ${where.join(' AND ')}`).all(...args) as {
    id: string;
  }[];

  for (const poll of polls) {
    const votes = db
      .prepare('SELECT student_id, selected_option FROM classroom_poll_votes WHERE poll_id = ?')
      .all(poll.id) as { student_id: string; selected_option: string }[];
    ctx.report.legacyCount += votes.length;
    if (votes.length === 0) continue;

    const activity = getAnswerActivityBySource(db, 'poll', poll.id);
    if (!activity) {
      if (canPush(ctx)) pushDiff(ctx, { kind: 'activity_missing', sourceId: poll.id, legacy: votes.length });
      continue;
    }
    const unified = loadUnifiedSessions(db, activity);
    ctx.report.unifiedCount += unified.size;

    const legacyByStudent = new Map(votes.map((vote) => [vote.student_id, vote.selected_option]));
    for (const vote of votes) {
      const rows = unified.get(vote.student_id);
      if (!rows) {
        if (canPush(ctx)) {
          pushDiff(ctx, {
            kind: 'missing_in_unified',
            sourceId: poll.id,
            studentId: vote.student_id,
            legacy: vote.selected_option,
          });
        }
        continue;
      }
      const items = rows.map((row) => row.item_key).filter((key): key is string => typeof key === 'string');
      if (items.length === 1 && items[0] === vote.selected_option) {
        ctx.report.matched += 1;
      } else if (canPush(ctx)) {
        pushDiff(ctx, {
          kind: 'value_mismatch',
          sourceId: poll.id,
          studentId: vote.student_id,
          field: 'selected_option',
          legacy: vote.selected_option,
          unified: items,
        });
      }
    }

    for (const studentId of unified.keys()) {
      if (legacyByStudent.has(studentId)) continue;
      if (canPush(ctx)) {
        pushDiff(ctx, {
          kind: 'extra_in_unified',
          sourceId: poll.id,
          studentId,
          unified: unified.get(studentId)?.map((row) => row.item_key) ?? [],
        });
      }
    }
  }
}

// ── 结课通票 ────────────────────────────────────────────────────────

interface ExitTicketLegacyRow {
  session_id: string;
  student_id: string;
  rating: number | null;
  puzzled_concept: string | null;
  feedback: string | null;
  core_answer: unknown;
  is_correct: number | null;
  tier_level: string | null;
  challenge_answer: unknown;
}

function reconcileExitTicket(db: Database.Database, opts: AnswerReconcileOptions, ctx: MutableReport): void {
  const where = ['1=1'];
  const args: unknown[] = [];
  if (opts.lessonId) {
    where.push('t.lesson_id = ?');
    args.push(opts.lessonId);
  }
  if (opts.sourceId) {
    where.push('t.session_id = ?');
    args.push(opts.sourceId);
  }

  const rows = db
    .prepare(
      `SELECT t.session_id, t.student_id, t.rating, t.puzzled_concept, t.feedback, t.core_answer,
              t.is_correct, t.tier_level, t.challenge_answer
         FROM classroom_exit_tickets t
        WHERE ${where.join(' AND ')}
        ORDER BY t.session_id ASC, t.student_id ASC`,
    )
    .all(...args) as ExitTicketLegacyRow[];

  for (const row of rows) {
    ctx.report.legacyCount += 1;
    const activity = getAnswerActivityBySource(db, 'exit_ticket', row.session_id);
    if (!activity) {
      if (canPush(ctx)) {
        pushDiff(ctx, { kind: 'activity_missing', sourceId: row.session_id, studentId: row.student_id });
      }
      continue;
    }

    const unified = loadUnifiedSessions(db, activity);
    ctx.report.unifiedCount += unified.size;
    const responses = unified.get(row.student_id);
    if (!responses) {
      if (canPush(ctx)) {
        pushDiff(ctx, { kind: 'missing_in_unified', sourceId: row.session_id, studentId: row.student_id });
      }
      continue;
    }

    const coreRow = responses.find((response) => response.item_key === 'core');
    const challengeRow = responses.find((response) => response.item_key === 'challenge');
    const core = parseJsonObject(coreRow?.response_json ?? null);
    const challenge = parseJsonObject(challengeRow?.response_json ?? null);
    const expectedScore = row.is_correct === 1 ? 1 : 0;

    let ok = true;
    ok = compareValue(ctx, row.session_id, row.student_id, 'core.answer', row.core_answer, core.answer) && ok;
    ok =
      compareValue(
        ctx,
        row.session_id,
        row.student_id,
        'core.isCorrect',
        row.is_correct === 1,
        coreRow?.is_correct === 1,
      ) && ok;
    ok = compareValue(ctx, row.session_id, row.student_id, 'core.rating', row.rating, core.rating) && ok;
    ok =
      compareValue(
        ctx,
        row.session_id,
        row.student_id,
        'core.puzzledConcept',
        row.puzzled_concept,
        core.puzzledConcept,
      ) && ok;
    ok = compareValue(ctx, row.session_id, row.student_id, 'core.tierLevel', row.tier_level, core.tierLevel) && ok;
    ok = compareValue(ctx, row.session_id, row.student_id, 'core.feedback', row.feedback, coreRow?.feedback) && ok;
    ok =
      compareValue(ctx, row.session_id, row.student_id, 'challenge.answer', row.challenge_answer, challenge.answer) &&
      ok;
    // session.score 由 is_correct 换算；顺手校验，防止镜像分数与判定不一致。
    ok = compareValue(ctx, row.session_id, row.student_id, 'session.score', expectedScore, responses[0]?.score) && ok;
    if (ok) ctx.report.matched += 1;
  }
}

// ── 白板随堂测 ──────────────────────────────────────────────────────

interface QuizLegacyRow {
  lesson_id: string;
  element_id: string;
  student_id: string;
  answer: string | null;
  score: number | null;
  is_correct: number | null;
}

function reconcileQuiz(db: Database.Database, opts: AnswerReconcileOptions, ctx: MutableReport): void {
  const where = ['1=1'];
  const args: unknown[] = [];
  if (opts.lessonId) {
    where.push('lesson_id = ?');
    args.push(opts.lessonId);
  }
  if (opts.sourceId) {
    where.push('element_id = ?');
    args.push(opts.sourceId);
  }

  const rows = db
    .prepare(
      `SELECT lesson_id, element_id, student_id, answer, score, is_correct
         FROM lesson_quiz_submissions
        WHERE ${where.join(' AND ')}
        ORDER BY element_id ASC, student_id ASC`,
    )
    .all(...args) as QuizLegacyRow[];

  const byElement = new Map<string, QuizLegacyRow[]>();
  for (const row of rows) {
    const bucket = byElement.get(row.element_id);
    if (bucket) bucket.push(row);
    else byElement.set(row.element_id, [row]);
  }

  for (const [elementId, submissions] of byElement) {
    ctx.report.legacyCount += submissions.length;
    const activity = getAnswerActivityBySource(db, 'whiteboard_quiz', elementId);
    if (!activity) {
      if (canPush(ctx)) pushDiff(ctx, { kind: 'activity_missing', sourceId: elementId, legacy: submissions.length });
      continue;
    }

    const unified = loadUnifiedSessions(db, activity);
    ctx.report.unifiedCount += unified.size;
    const legacyStudents = new Set(submissions.map((row) => row.student_id));

    for (const submission of submissions) {
      const responses = unified.get(submission.student_id);
      if (!responses) {
        if (canPush(ctx)) {
          pushDiff(ctx, {
            kind: 'missing_in_unified',
            sourceId: elementId,
            studentId: submission.student_id,
            legacy: submission.answer,
          });
        }
        continue;
      }
      const response = responses.find((item) => item.item_key === elementId);
      const payload = parseJsonObject(response?.response_json ?? null);
      let ok = true;
      ok = compareValue(ctx, elementId, submission.student_id, 'answer', submission.answer, payload.answer) && ok;
      ok = compareValue(ctx, elementId, submission.student_id, 'score', submission.score ?? 0, response?.score) && ok;
      ok =
        compareValue(
          ctx,
          elementId,
          submission.student_id,
          'isCorrect',
          submission.is_correct === 1,
          response?.is_correct === 1,
        ) && ok;
      if (ok) ctx.report.matched += 1;
    }

    for (const studentId of unified.keys()) {
      if (legacyStudents.has(studentId)) continue;
      if (canPush(ctx)) pushDiff(ctx, { kind: 'extra_in_unified', sourceId: elementId, studentId });
    }
  }
}

/**
 * 生成只读对账报告。
 *
 * 注意：`unifiedCount` 是「命中的新表会话数」，同一学生跨多次调用不重复计数；
 * `matched` 是逐条旧行完全一致的条数。理想状态：`matched === legacyCount` 且
 * `differences.length === 0`。
 */
export function reconcileAnswerChannel(db: Database.Database, options: AnswerReconcileOptions): AnswerReconcileReport {
  const ctx: MutableReport = {
    limit: Math.max(1, Math.min(options.limit ?? 200, 2000)),
    report: {
      source: options.source,
      lessonId: options.lessonId ?? null,
      sourceId: options.sourceId ?? null,
      generatedAt: Date.now(),
      legacyCount: 0,
      unifiedCount: 0,
      matched: 0,
      differences: [],
      truncated: false,
    },
  };

  if (options.source === 'poll') reconcilePoll(db, options, ctx);
  else if (options.source === 'exit_ticket') reconcileExitTicket(db, options, ctx);
  else reconcileQuiz(db, options, ctx);

  return ctx.report;
}
