/**
 * 课堂测评投影适配器（阶段 4，只读）。
 *
 * 测评是最敏感链路（考试），因此**不迁移 `assessment_*` 表**：旧表仍是唯一事实源，
 * 本适配器只在 `read=unified` 时把 attempt / answer 翻译成统一 DTO（优化计划 §9.3）。
 *
 * - 活动粒度 = `assessment_assignments.id`（教师一次发布 / 一次汇总的对象）；
 * - 会话粒度 = `assessment_attempts.id`，投影 id 为 `proj:assessment:<attemptId>`；
 * - 学生可见性沿用 `canStudentSeeScore / canStudentSeeAnalysis` 的三态口径，
 *   实时写入 `reveal_policy_json`（教师发布成绩后统一读面才会放开分数）。
 */
import type Database from 'better-sqlite3';
import { canStudentSeeAnalysis, canStudentSeeScore } from '../../../../packages/core/assessment/serialize.js';
import { parseAssessmentSettings } from '../../../../packages/core/assessment/settings.js';
import type { AssessmentKind } from '../../../../packages/core/assessment/types.js';
import type { AnswerActivityDto, AnswerRevealAfterSubmit } from '../../../../packages/core/answer-contract/index.js';
import type { AnswerProjectionAdapter, ProjectedActivitySeed, ProjectedSubmission } from '../projection-types.js';

interface AssignmentRow {
  id: string;
  assessment_id: string;
  class_id: string;
  lesson_id: string | null;
  session_id: string | null;
  status: string;
  score_released: number;
  kind: string;
  title: string;
  settings_json: string | null;
}

interface AttemptRow {
  id: string;
  student_id: string | null;
  attempt_no: number;
  status: string;
  started_at: number;
  submitted_at: number | null;
  score: number | null;
  max_score: number | null;
  needs_manual_review: number;
}

interface AnswerRow {
  attempt_id: string;
  item_id: string;
  answer_json: string | null;
  score: number | null;
  is_correct: number | null;
  feedback: string | null;
  updated_at: number;
}

function readJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* 坏行按空配置处理，不影响读面 */
  }
  return {};
}

function parseJsonValue(raw: string | null): unknown {
  if (raw === null || raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readAssignment(db: Database.Database, assignmentId: string): AssignmentRow | undefined {
  return db
    .prepare(
      `SELECT a.id, a.assessment_id, a.class_id, a.lesson_id, a.session_id, a.status, a.score_released,
              s.kind, s.title, s.settings_json
         FROM assessment_assignments a
         JOIN assessments s ON s.id = a.assessment_id
        WHERE a.id = ?`,
    )
    .get(assignmentId) as AssignmentRow | undefined;
}

/** 把测评的三态可见性换算成统一 `reveal_policy`（发布成绩后自动放开）。 */
function deriveRevealPolicy(row: AssignmentRow): Record<string, unknown> {
  const settings = parseAssessmentSettings(row.kind as AssessmentKind, readJsonObject(row.settings_json));
  const submitted = true;
  const scoreInput = {
    visibility: settings.resultVisibility,
    scoreReleased: row.score_released === 1,
    submitted,
  };
  let afterSubmit: AnswerRevealAfterSubmit = 'none';
  if (canStudentSeeScore(scoreInput)) {
    afterSubmit = canStudentSeeAnalysis({ ...scoreInput, showItemAnalysis: settings.showItemAnalysis })
      ? 'answer_index'
      : 'score';
  }
  return { afterSubmit, analysis: afterSubmit === 'answer_index' };
}

function mapAttemptStatus(raw: string): ProjectedSubmission['status'] {
  if (raw === 'graded' || raw === 'released' || raw === 'submitted') return raw;
  return 'in_progress';
}

export const assessmentProjectionAdapter: AnswerProjectionAdapter = {
  sourceType: 'assessment',
  adapterId: 'assessment',

  resolveActivity(db, sourceId): ProjectedActivitySeed | null {
    const row = readAssignment(db, sourceId);
    if (!row) return null;
    const settings = parseAssessmentSettings(row.kind as AssessmentKind, readJsonObject(row.settings_json));
    return {
      sourceId: row.id,
      title: row.title?.trim() || '课堂测评',
      lessonId: row.lesson_id ?? null,
      classId: row.class_id ?? null,
      classroomSessionId: row.session_id ?? null,
      runId: null,
      status: row.status === 'closed' ? 'closed' : 'open',
      identityMode: settings.anonymous ? 'anonymous' : 'named',
      gradingPolicy: row.kind === 'survey' ? 'none' : 'auto',
      submitPolicy: 'replace',
      revealPolicy: deriveRevealPolicy(row),
      config: { assessmentId: row.assessment_id, kind: row.kind, resultVisibility: settings.resultVisibility },
    };
  },

  collectSubmissions(db, activity: AnswerActivityDto): ProjectedSubmission[] {
    const attempts = db
      .prepare(
        `SELECT id, student_id, attempt_no, status, started_at, submitted_at, score, max_score, needs_manual_review
           FROM assessment_attempts
          WHERE assignment_id = ?
          ORDER BY submitted_at IS NULL, submitted_at ASC, started_at ASC`,
      )
      .all(activity.sourceId) as AttemptRow[];
    if (attempts.length === 0) return [];

    const attemptIds = attempts.map((row) => row.id);
    const placeholders = attemptIds.map(() => '?').join(',');
    const answers = db
      .prepare(
        `SELECT attempt_id, item_id, answer_json, score, is_correct, feedback, updated_at
           FROM assessment_answers
          WHERE attempt_id IN (${placeholders})
          ORDER BY item_id ASC`,
      )
      .all(...attemptIds) as AnswerRow[];

    const byAttempt = new Map<string, AnswerRow[]>();
    for (const answer of answers) {
      const bucket = byAttempt.get(answer.attempt_id);
      if (bucket) bucket.push(answer);
      else byAttempt.set(answer.attempt_id, [answer]);
    }

    return attempts.map((attempt) => {
      const rows = byAttempt.get(attempt.id) ?? [];
      return {
        nativeSessionId: attempt.id,
        studentId: attempt.student_id,
        attemptNo: attempt.attempt_no,
        status: mapAttemptStatus(attempt.status),
        startedAt: attempt.started_at,
        submittedAt: attempt.submitted_at,
        score: attempt.score,
        maxScore: attempt.max_score,
        needsManualReview: attempt.needs_manual_review === 1,
        updatedAt: attempt.submitted_at ?? attempt.started_at,
        responses: rows.map((row) => ({
          itemKey: row.item_id,
          response: parseJsonValue(row.answer_json),
          score: row.score,
          isCorrect: row.is_correct === null ? null : row.is_correct === 1,
          feedback: row.feedback,
        })),
      };
    });
  },

  resolveSourceIdBySession(db, nativeSessionId): string | null {
    const row = db.prepare('SELECT assignment_id FROM assessment_attempts WHERE id = ?').get(nativeSessionId) as
      { assignment_id: string } | undefined;
    return row?.assignment_id ?? null;
  },
};
