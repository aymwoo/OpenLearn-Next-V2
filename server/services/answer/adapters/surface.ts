/**
 * 作业投影适配器（阶段 4，只读）。
 *
 * 作业定义仍在 `assignments / plugin_assignments`，作答事实在
 * `learning_surface_attempts`（`kind='assignment'` 的 Surface）。本阶段只投影
 * 「提交事实 + 成绩」，不迁移任何表、不写新表行（优化计划 §9.1 作业条目）。
 *
 * - 活动粒度 = 作业 id（Surface `owner_id`）；
 * - 会话粒度 = `learning_surface_attempts.id`，投影 id 为 `proj:surface_assignment:<attemptId>`；
 * - `item_key='submission'`，预演（`is_preview=1`）的 attempt 不计入统计。
 */
import type Database from 'better-sqlite3';
import type { AnswerActivityDto, AnswerSessionStatus } from '../../../../packages/core/answer-contract/index.js';
import type { AnswerProjectionAdapter, ProjectedActivitySeed, ProjectedSubmission } from '../projection-types.js';

interface AssignmentRow {
  id: string;
  lesson_id: string | null;
  class_id: string | null;
  title: string;
}

interface SurfaceRow {
  id: string;
  lesson_id: string;
  owner_id: string;
}

interface AttemptRow {
  id: string;
  student_id: string;
  attempt_no: number;
  status: string;
  score: number | null;
  max_score: number | null;
  completion: number | null;
  state_json: string | null;
  is_preview: number;
  submitted_at: number | null;
  graded_at: number | null;
  created_at: number;
  updated_at: number;
}

function findAssignment(db: Database.Database, assignmentId: string): AssignmentRow | undefined {
  const hub = db
    .prepare('SELECT id, lesson_id, class_id, title FROM plugin_assignments WHERE id = ?')
    .get(assignmentId) as AssignmentRow | undefined;
  if (hub) return hub;
  return db.prepare('SELECT id, lesson_id, class_id, title FROM assignments WHERE id = ?').get(assignmentId) as
    AssignmentRow | undefined;
}

function findSurface(
  db: Database.Database,
  assignmentId: string,
  surfaceIdHint?: string | null,
): SurfaceRow | undefined {
  const byOwner = db
    .prepare("SELECT id, lesson_id, owner_id FROM learning_surfaces WHERE kind = 'assignment' AND owner_id = ?")
    .get(assignmentId) as SurfaceRow | undefined;
  if (byOwner) return byOwner;
  if (!surfaceIdHint) return undefined;
  return db
    .prepare("SELECT id, lesson_id, owner_id FROM learning_surfaces WHERE id = ? AND kind = 'assignment'")
    .get(surfaceIdHint) as SurfaceRow | undefined;
}

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* 坏行按空状态处理 */
  }
  return {};
}

function mapAttemptStatus(raw: string): AnswerSessionStatus {
  if (raw === 'graded') return 'graded';
  if (raw === 'submitted' || raw === 'released') return 'submitted';
  return 'in_progress';
}

function readSurfaceId(activity: AnswerActivityDto): string | null {
  const surfaceId = activity.config.surfaceId;
  return typeof surfaceId === 'string' && surfaceId.trim() ? surfaceId.trim() : null;
}

export const surfaceProjectionAdapter: AnswerProjectionAdapter = {
  sourceType: 'surface_assignment',
  adapterId: 'surface',

  resolveActivity(db, sourceId): ProjectedActivitySeed | null {
    const assignment = findAssignment(db, sourceId);
    const surface = findSurface(db, sourceId);
    if (!assignment && !surface) return null;
    return {
      sourceId,
      title: assignment?.title?.trim() || '作业提交',
      lessonId: assignment?.lesson_id ?? surface?.lesson_id ?? null,
      classId: assignment?.class_id ?? null,
      classroomSessionId: null,
      runId: null,
      status: 'open',
      identityMode: 'named',
      gradingPolicy: 'manual',
      submitPolicy: 'replace',
      revealPolicy: {},
      config: { surfaceId: surface?.id ?? null },
    };
  },

  collectSubmissions(db, activity: AnswerActivityDto): ProjectedSubmission[] {
    const surface = findSurface(db, activity.sourceId, readSurfaceId(activity));
    if (!surface) return [];

    const rows = db
      .prepare(
        `SELECT id, student_id, attempt_no, status, score, max_score, completion, state_json,
                is_preview, submitted_at, graded_at, created_at, updated_at
           FROM learning_surface_attempts
          WHERE surface_id = ? AND is_preview = 0
          ORDER BY attempt_no ASC, student_id ASC`,
      )
      .all(surface.id) as AttemptRow[];

    return rows.map((row) => {
      const status = mapAttemptStatus(row.status);
      const state = parseJsonObject(row.state_json);
      return {
        nativeSessionId: row.id,
        studentId: row.student_id,
        attemptNo: row.attempt_no,
        status,
        startedAt: row.created_at,
        submittedAt: row.submitted_at,
        score: row.score,
        maxScore: row.max_score,
        updatedAt: row.graded_at ?? row.submitted_at ?? row.updated_at,
        responses: [
          {
            itemKey: 'submission',
            response: { status: row.status, completion: row.completion, state },
            score: row.score,
            isCorrect: null,
          },
        ],
      };
    });
  },

  resolveSourceIdBySession(db, nativeSessionId): string | null {
    const row = db
      .prepare(
        `SELECT a.surface_id AS surface_id, s.owner_id AS owner_id
           FROM learning_surface_attempts a
           LEFT JOIN learning_surfaces s ON s.id = a.surface_id
          WHERE a.id = ?`,
      )
      .get(nativeSessionId) as { surface_id: string; owner_id: string | null } | undefined;
    if (!row) return null;
    return row.owner_id ?? row.surface_id;
  },
};
