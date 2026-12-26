/**
 * 统一答题通道 · `reconcile --apply` 补数（阶段 3）。
 *
 * 与 `answer-reconcile.ts` 的分工：
 * - 对账（只读）负责回答「新旧差在哪」；
 * - 本模块负责把旧表里**已经存在**的作答补写成新表会话/响应，让对账收敛到 0 差异。
 *
 * 实现方式是复用阶段 2 的适配器（`adapters/*`），而不是另写一套 INSERT：
 * 镜像写入与历史补数必须产生完全相同的行，否则对账会永远报 `value_mismatch`。
 *
 * 匿名口径（阶段 2 遗留项）：
 * - 旧表（`classroom_poll_votes` / `classroom_exit_tickets` / `lesson_quiz_submissions`）
 *   只有 `student_id`，没有匿名键；因此历史数据**一律按 `identity_mode=named` 回填**；
 * - `student_id` 为空的历史行无法确定归属，跳过并记入 `skipped`（reason=`missing_student_id`），
 *   不伪造匿名键 —— 伪造会让后续真实匿名提交与历史行撞唯一索引；
 * - 白板元素已删除的提交（元素行不存在）无法重建题目，跳过记 `element_missing`。
 */
import type Database from 'better-sqlite3';
import { writePollVoteMirror } from './adapters/poll.js';
import { writeExitTicketMirror } from './adapters/exit-ticket.js';
import { writeQuizSubmitMirror } from './adapters/quiz.js';
import type { AnswerReconcileOptions, AnswerReconcileSource } from './answer-reconcile.js';

export type AnswerBackfillSkipReason = 'missing_student_id' | 'element_missing' | 'write_failed';

export interface AnswerBackfillSkip {
  readonly sourceId: string;
  readonly studentId?: string | null;
  readonly reason: AnswerBackfillSkipReason;
  readonly detail?: string;
}

export interface AnswerBackfillReport {
  readonly source: AnswerReconcileSource;
  readonly lessonId: string | null;
  readonly sourceId: string | null;
  readonly appliedAt: number;
  /** 处理过的旧通道对象数（poll / classroom session / quiz element）。 */
  readonly activities: number;
  /** 成功补写的旧作答行数（会话 + 响应走镜像原语，幂等覆盖）。 */
  readonly sessions: number;
  readonly skipped: AnswerBackfillSkip[];
}

interface BackfillContext {
  activities: number;
  sessions: number;
  skipped: AnswerBackfillSkip[];
}

interface PollBackfillRow {
  poll_id: string;
  lesson_id: string | null;
  session_id: string | null;
  class_id: string | null;
}

interface PollVoteRow {
  student_id: string | null;
  selected_option: string | null;
  voted_at: number | null;
}

interface ExitTicketBackfillRow {
  session_id: string;
  lesson_id: string | null;
  class_id: string | null;
  student_id: string | null;
  rating: number | null;
  puzzled_concept: string | null;
  feedback: string | null;
  core_answer: unknown;
  is_correct: number | null;
  tier_level: string | null;
  challenge_answer: unknown;
  created_at: number | null;
}

interface QuizBackfillRow {
  lesson_id: string;
  element_id: string;
  student_id: string | null;
  answer: string | null;
  score: number | null;
  is_correct: number | null;
  submitted_at: number | null;
  element_found: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function backfillPoll(db: Database.Database, options: AnswerReconcileOptions, ctx: BackfillContext): void {
  const where = ['1=1'];
  const args: unknown[] = [];
  if (options.lessonId) {
    where.push('p.lesson_id = ?');
    args.push(options.lessonId);
  }
  if (options.sourceId) {
    where.push('p.id = ?');
    args.push(options.sourceId);
  }

  const polls = db
    .prepare(
      `SELECT p.id AS poll_id, p.lesson_id, p.session_id, cs.class_id
         FROM classroom_quick_polls p
         LEFT JOIN classroom_sessions cs ON cs.id = p.session_id
        WHERE ${where.join(' AND ')}
        ORDER BY p.created_at ASC`,
    )
    .all(...args) as PollBackfillRow[];

  for (const poll of polls) {
    const votes = db
      .prepare('SELECT student_id, selected_option, voted_at FROM classroom_poll_votes WHERE poll_id = ?')
      .all(poll.poll_id) as PollVoteRow[];
    if (votes.length === 0) continue;
    ctx.activities += 1;

    for (const vote of votes) {
      const studentId = typeof vote.student_id === 'string' ? vote.student_id.trim() : '';
      if (!studentId) {
        ctx.skipped.push({ sourceId: poll.poll_id, reason: 'missing_student_id' });
        continue;
      }
      const option = typeof vote.selected_option === 'string' ? vote.selected_option : '';
      if (!option) {
        ctx.skipped.push({ sourceId: poll.poll_id, studentId, reason: 'write_failed', detail: 'missing option' });
        continue;
      }
      try {
        writePollVoteMirror(db, {
          pollId: poll.poll_id,
          lessonId: poll.lesson_id ?? '',
          classroomSessionId: poll.session_id ?? '',
          classId: poll.class_id,
          studentId,
          option,
          votedAt: vote.voted_at ?? Date.now(),
        });
        ctx.sessions += 1;
      } catch (error) {
        ctx.skipped.push({ sourceId: poll.poll_id, studentId, reason: 'write_failed', detail: errorMessage(error) });
      }
    }
  }
}

function backfillExitTicket(db: Database.Database, options: AnswerReconcileOptions, ctx: BackfillContext): void {
  const where = ['1=1'];
  const args: unknown[] = [];
  if (options.lessonId) {
    where.push('t.lesson_id = ?');
    args.push(options.lessonId);
  }
  if (options.sourceId) {
    where.push('t.session_id = ?');
    args.push(options.sourceId);
  }

  const rows = db
    .prepare(
      `SELECT t.session_id, t.lesson_id, cs.class_id, t.student_id, t.rating, t.puzzled_concept,
              t.feedback, t.core_answer, t.is_correct, t.tier_level, t.challenge_answer, t.created_at
         FROM classroom_exit_tickets t
         LEFT JOIN classroom_sessions cs ON cs.id = t.session_id
        WHERE ${where.join(' AND ')}
        ORDER BY t.session_id ASC, t.student_id ASC`,
    )
    .all(...args) as ExitTicketBackfillRow[];

  const seenSessions = new Set<string>();
  for (const row of rows) {
    if (!seenSessions.has(row.session_id)) {
      seenSessions.add(row.session_id);
      ctx.activities += 1;
    }
    const studentId = typeof row.student_id === 'string' ? row.student_id.trim() : '';
    if (!studentId) {
      ctx.skipped.push({ sourceId: row.session_id, reason: 'missing_student_id' });
      continue;
    }
    try {
      writeExitTicketMirror(db, {
        classroomSessionId: row.session_id,
        lessonId: row.lesson_id ?? '',
        classId: row.class_id,
        studentId,
        rating: row.rating,
        puzzledConcept: row.puzzled_concept,
        feedback: row.feedback,
        coreAnswer: row.core_answer,
        isCorrect: row.is_correct === 1,
        tierLevel: row.tier_level,
        challengeAnswer: row.challenge_answer,
        submittedAt: row.created_at ?? Date.now(),
      });
      ctx.sessions += 1;
    } catch (error) {
      ctx.skipped.push({ sourceId: row.session_id, studentId, reason: 'write_failed', detail: errorMessage(error) });
    }
  }
}

function backfillQuiz(db: Database.Database, options: AnswerReconcileOptions, ctx: BackfillContext): void {
  const where = ['1=1'];
  const args: unknown[] = [];
  if (options.lessonId) {
    where.push('q.lesson_id = ?');
    args.push(options.lessonId);
  }
  if (options.sourceId) {
    where.push('q.element_id = ?');
    args.push(options.sourceId);
  }

  const rows = db
    .prepare(
      `SELECT q.lesson_id, q.element_id, q.student_id, q.answer, q.score, q.is_correct, q.submitted_at,
              w.id AS element_found
         FROM lesson_quiz_submissions q
         LEFT JOIN whiteboard_elements w ON w.id = q.element_id AND w.lesson_id = q.lesson_id
        WHERE ${where.join(' AND ')}
        ORDER BY q.element_id ASC, q.student_id ASC`,
    )
    .all(...args) as QuizBackfillRow[];

  const seenElements = new Set<string>();
  for (const row of rows) {
    if (!seenElements.has(row.element_id)) {
      seenElements.add(row.element_id);
      ctx.activities += 1;
    }
    const studentId = typeof row.student_id === 'string' ? row.student_id.trim() : '';
    if (!studentId) {
      ctx.skipped.push({ sourceId: row.element_id, reason: 'missing_student_id' });
      continue;
    }
    if (!row.element_found) {
      ctx.skipped.push({ sourceId: row.element_id, studentId, reason: 'element_missing' });
      continue;
    }
    try {
      writeQuizSubmitMirror(db, {
        lessonId: row.lesson_id,
        elementId: row.element_id,
        studentId,
        answer: row.answer,
        score: Number(row.score ?? 0),
        isCorrect: row.is_correct === 1,
        submittedAt: row.submitted_at ?? Date.now(),
      });
      ctx.sessions += 1;
    } catch (error) {
      ctx.skipped.push({ sourceId: row.element_id, studentId, reason: 'write_failed', detail: errorMessage(error) });
    }
  }
}

/**
 * 把旧表里已有的作答幂等补写到 `answer_sessions` / `answer_responses`。
 *
 * 可重复执行：适配器按 `(activity, student, attempt 1)` upsert 会话、先删后插响应，
 * 重复跑不会累积脏行。跑完后用 `reconcileAnswerChannel` 复核应得到 0 差异。
 */
export function backfillAnswerChannel(db: Database.Database, options: AnswerReconcileOptions): AnswerBackfillReport {
  const ctx: BackfillContext = { activities: 0, sessions: 0, skipped: [] };
  if (options.source === 'poll') backfillPoll(db, options, ctx);
  else if (options.source === 'exit_ticket') backfillExitTicket(db, options, ctx);
  else backfillQuiz(db, options, ctx);

  return {
    source: options.source,
    lessonId: options.lessonId ?? null,
    sourceId: options.sourceId ?? null,
    appliedAt: Date.now(),
    activities: ctx.activities,
    sessions: ctx.sessions,
    skipped: ctx.skipped,
  };
}
