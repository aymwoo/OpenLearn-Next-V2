/**
 * 统一答题通道 · 统一读面（阶段 3 起，阶段 4 扩展到投影来源）。
 *
 * 两种来源共用同一套出口：
 * - **authoritative**（poll / exit_ticket / whiteboard_quiz）：直接读 `answer_*` 表；
 * - **projection**（buzzer / assessment / xuean_activity / courseware / surface_assignment）：
 *   旧表仍是事实源，委托 `answer-projection.ts` 实时翻译（阶段 4）。
 *
 * 读模型口径（计划 §5.2 / §7.2）：
 * - `summary`：参与 / 完成 / 分布 / 正确率 / 待批改，匿名活动不带身份；
 * - `submissions`：逐生明细，`identity_mode=anonymous` 强制去标识；
 * - `export`：CSV 带 BOM（与 `assessments.ts` 的导出口径一致），不含 `anon_key`。
 */
import type Database from 'better-sqlite3';
import type { AnswerActivityDto, AnswerResponseDto } from '../../../packages/core/answer-contract/index.js';
import { listAnswerResponses } from './answer-service.js';
import { buildProjectedAnswerSummary, listProjectedAnswerSubmissions } from './answer-projection.js';

export interface AnswerDistributionBucket {
  readonly itemKey: string;
  readonly count: number;
}

export interface AnswerActivitySummary {
  readonly activityId: string;
  readonly sourceType: string;
  readonly adapter: string;
  readonly title: string;
  readonly status: string;
  readonly identityMode: string;
  readonly totalItems: number;
  /** 有会话的参与人数（含未提交，与后续自动保存兼容）。 */
  readonly participantCount: number;
  readonly submittedCount: number;
  readonly gradedCount: number;
  readonly needsManualReviewCount: number;
  readonly averageScore: number | null;
  readonly maxScore: number | null;
  readonly accuracy: number | null;
  readonly distribution: AnswerDistributionBucket[];
  readonly updatedAt: number;
}

export interface AnswerSubmission {
  readonly sessionId: string;
  readonly studentId: string | null;
  readonly attemptNo: number;
  readonly status: string;
  readonly score: number | null;
  readonly maxScore: number | null;
  readonly needsManualReview: boolean;
  readonly submittedAt: number | null;
  readonly updatedAt: number;
  readonly responses: AnswerResponseDto[];
}

interface SummaryAggregateRow {
  participants: number;
  submitted: number;
  graded: number;
  needs_manual_review: number;
  avg_score: number | null;
  max_score: number | null;
  updated_at: number | null;
}

interface DistributionRow {
  item_key: string;
  count: number;
}

interface AccuracyRow {
  decided: number;
  correct: number;
}

interface SubmissionRow {
  id: string;
  student_id: string | null;
  attempt_no: number;
  status: string;
  score: number | null;
  max_score: number | null;
  needs_manual_review: number;
  submitted_at: number | null;
  updated_at: number;
}

/** 教师侧聚合。分数统计只覆盖已提交会话，避免把进行中的空会话算进平均分。 */
export function buildAnswerActivitySummary(db: Database.Database, activity: AnswerActivityDto): AnswerActivitySummary {
  // 投影来源不写 answer_*：交给适配器读旧表并翻译（阶段 4）。
  if (activity.mode === 'projection') return buildProjectedAnswerSummary(db, activity);

  const aggregate = db
    .prepare(
      `SELECT COUNT(*) AS participants,
              SUM(CASE WHEN status IN ('submitted','graded','released') THEN 1 ELSE 0 END) AS submitted,
              SUM(CASE WHEN status IN ('graded','released') THEN 1 ELSE 0 END) AS graded,
              SUM(CASE WHEN needs_manual_review = 1 THEN 1 ELSE 0 END) AS needs_manual_review,
              AVG(CASE WHEN status IN ('submitted','graded','released') THEN score END) AS avg_score,
              MAX(max_score) AS max_score,
              MAX(updated_at) AS updated_at
         FROM answer_sessions
        WHERE activity_id = ?`,
    )
    .get(activity.id) as SummaryAggregateRow;

  const items = db.prepare('SELECT COUNT(*) AS n FROM answer_items WHERE activity_id = ?').get(activity.id) as {
    n: number;
  };

  const distribution = (
    db
      .prepare(
        `SELECT r.item_key AS item_key, COUNT(*) AS count
           FROM answer_responses r
           JOIN answer_sessions s ON s.id = r.session_id
          WHERE s.activity_id = ? AND s.status IN ('submitted','graded','released')
          GROUP BY r.item_key
          ORDER BY count DESC, r.item_key ASC`,
      )
      .all(activity.id) as DistributionRow[]
  ).map((row) => ({ itemKey: row.item_key, count: row.count }));

  const accuracyRow = db
    .prepare(
      `SELECT COUNT(*) AS decided, SUM(CASE WHEN r.is_correct = 1 THEN 1 ELSE 0 END) AS correct
         FROM answer_responses r
         JOIN answer_sessions s ON s.id = r.session_id
        WHERE s.activity_id = ? AND s.status IN ('submitted','graded','released') AND r.is_correct IS NOT NULL`,
    )
    .get(activity.id) as AccuracyRow;

  return {
    activityId: activity.id,
    sourceType: activity.sourceType,
    adapter: activity.adapter,
    title: activity.title,
    status: activity.status,
    identityMode: activity.identityMode,
    totalItems: items.n,
    participantCount: Number(aggregate?.participants) || 0,
    submittedCount: Number(aggregate?.submitted) || 0,
    gradedCount: Number(aggregate?.graded) || 0,
    needsManualReviewCount: Number(aggregate?.needs_manual_review) || 0,
    averageScore:
      aggregate?.avg_score === null || aggregate?.avg_score === undefined ? null : Number(aggregate.avg_score),
    maxScore: aggregate?.max_score === null || aggregate?.max_score === undefined ? null : Number(aggregate.max_score),
    accuracy:
      accuracyRow && Number(accuracyRow.decided) > 0 ? Number(accuracyRow.correct) / Number(accuracyRow.decided) : null,
    distribution,
    updatedAt: Number(aggregate?.updated_at) || activity.updatedAt,
  };
}

/**
 * 逐生明细。
 *
 * 匿名活动对**所有**调用方都不返回 `studentId`（连管理员也不返回，因为出口是
 * 教师读接口，按计划 §7.2「匿名/identity_mode=anonymous 强制去标识」）。
 * `sessionId` 仍保留，用于批改 / 导出定位。
 */
export function listAnswerSubmissions(db: Database.Database, activity: AnswerActivityDto): AnswerSubmission[] {
  // 投影来源：旧表实时翻译，同样按 `identity_mode` 去标识。
  if (activity.mode === 'projection') return listProjectedAnswerSubmissions(db, activity);

  const rows = db
    .prepare(
      `SELECT id, student_id, attempt_no, status, score, max_score, needs_manual_review, submitted_at, updated_at
         FROM answer_sessions
        WHERE activity_id = ?
        ORDER BY submitted_at ASC, created_at ASC`,
    )
    .all(activity.id) as SubmissionRow[];

  const anonymous = activity.identityMode === 'anonymous';
  return rows.map((row) => ({
    sessionId: row.id,
    studentId: anonymous ? null : row.student_id,
    attemptNo: row.attempt_no,
    status: row.status,
    score: row.score,
    maxScore: row.max_score,
    needsManualReview: row.needs_manual_review === 1,
    submittedAt: row.submitted_at,
    updatedAt: row.updated_at,
    responses: listAnswerResponses(db, row.id),
  }));
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * 导出 CSV（UTF-8 BOM，Excel 直接打开不乱码）。
 *
 * 一行一个提交；作答以 `itemKey=value` 的 JSON 串放在末列，避免列数随题目变化。
 */
export function renderAnswerSubmissionsCsv(activity: AnswerActivityDto, submissions: AnswerSubmission[]): string {
  const header = ['session_id', 'student_id', 'status', 'score', 'max_score', 'submitted_at', 'answers'];
  const lines = [header.join(',')];
  for (const submission of submissions) {
    const answers = Object.fromEntries(submission.responses.map((response) => [response.itemKey, response.response]));
    lines.push(
      [
        submission.sessionId,
        submission.studentId ?? '',
        submission.status,
        submission.score ?? '',
        submission.maxScore ?? '',
        submission.submittedAt ?? '',
        JSON.stringify(answers),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  // \uFEFF = BOM；与 assessments.ts 的导出口径一致。
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
