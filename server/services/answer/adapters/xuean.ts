/**
 * 学案活动投影适配器（阶段 4，只读）。
 *
 * 学案活动的运行窗口、状态白名单与「graded 只能教师写入」仍由
 * `lesson-activities.ts / activity-run-service.ts` 判定；本阶段不迁移 `activity_progress`，
 * 只把旧表翻译成统一读面（优化计划 §9.3 学案活动条目）。
 *
 * - 活动粒度 = `lesson_activities.id`，课堂运行实例为 `<activityId>#<runId>`；
 * - 会话粒度 = `activity_progress(student_id)`，投影 id 为
 *   `proj:xuean_activity:<activityId>#<studentId>`；
 * - `item_key='progress'`，响应保留进度百分比与教师认证标记。
 */
import type Database from 'better-sqlite3';
import type { AnswerActivityDto, AnswerSessionStatus } from '../../../../packages/core/answer-contract/index.js';
import type { AnswerProjectionAdapter, ProjectedActivitySeed, ProjectedSubmission } from '../projection-types.js';

interface LessonActivityRow {
  id: string;
  lesson_id: string;
  type: string;
  title: string;
  config_json: string | null;
  required: number;
  rubric_json: string | null;
  due_at: number | null;
}

interface ProgressRow {
  student_id: string;
  status: string;
  progress_percent: number;
  verified: number;
  score: number | null;
  graded_at: number | null;
  last_activity_at: number | null;
}

const PROGRESS_ITEM_KEY = 'progress';

/** `source_id` 形如 `<activityId>` 或 `<activityId>#<runId>`。 */
function splitSourceId(sourceId: string): { activityId: string; runId: string | null } {
  const index = sourceId.indexOf('#');
  if (index <= 0) return { activityId: sourceId, runId: null };
  const runId = sourceId.slice(index + 1).trim();
  return { activityId: sourceId.slice(0, index), runId: runId || null };
}

function readActivity(db: Database.Database, activityId: string): LessonActivityRow | undefined {
  return db
    .prepare(
      `SELECT id, lesson_id, type, title, config_json, required, rubric_json, due_at
         FROM lesson_activities WHERE id = ?`,
    )
    .get(activityId) as LessonActivityRow | undefined;
}

function mapProgressStatus(raw: string): AnswerSessionStatus {
  if (raw === 'graded') return 'graded';
  if (raw === 'submitted') return 'submitted';
  return 'in_progress';
}

export const xueanProjectionAdapter: AnswerProjectionAdapter = {
  sourceType: 'xuean_activity',
  adapterId: 'xuean',

  resolveActivity(db, sourceId): ProjectedActivitySeed | null {
    const { activityId, runId } = splitSourceId(sourceId);
    const row = readActivity(db, activityId);
    if (!row) return null;
    const now = Date.now();
    return {
      sourceId,
      title: row.title?.trim() || '学案活动',
      lessonId: row.lesson_id,
      classId: null,
      classroomSessionId: null,
      runId,
      status: row.due_at !== null && row.due_at > 0 && now > row.due_at ? 'closed' : 'open',
      identityMode: 'named',
      gradingPolicy: row.rubric_json ? 'manual' : 'none',
      submitPolicy: 'replace',
      revealPolicy: {},
      config: { activityType: row.type, required: row.required === 1, activityId },
    };
  },

  collectSubmissions(db, activity: AnswerActivityDto): ProjectedSubmission[] {
    const { activityId } = splitSourceId(activity.sourceId);
    const rows = db
      .prepare(
        `SELECT student_id, status, progress_percent, verified, score, graded_at, last_activity_at
           FROM activity_progress
          WHERE activity_id = ?
          ORDER BY student_id ASC`,
      )
      .all(activityId) as ProgressRow[];

    return rows.map((row) => {
      const status = mapProgressStatus(row.status);
      const touchedAt = row.last_activity_at ?? row.graded_at ?? 0;
      return {
        nativeSessionId: `${activity.sourceId}#${row.student_id}`,
        studentId: row.student_id,
        attemptNo: 1,
        status,
        startedAt: touchedAt,
        submittedAt: status === 'in_progress' ? null : touchedAt,
        score: row.score,
        maxScore: null,
        updatedAt: row.graded_at ?? touchedAt,
        responses: [
          {
            itemKey: PROGRESS_ITEM_KEY,
            response: {
              status: row.status,
              progressPercent: row.progress_percent,
              verified: row.verified === 1,
            },
            score: row.score,
            isCorrect: null,
          },
        ],
      };
    });
  },

  resolveSourceIdBySession(db, nativeSessionId): string | null {
    const index = nativeSessionId.lastIndexOf('#');
    if (index <= 0) return null;
    const sourceId = nativeSessionId.slice(0, index);
    const { activityId } = splitSourceId(sourceId);
    const exists = db.prepare('SELECT 1 AS ok FROM lesson_activities WHERE id = ?').get(activityId);
    return exists ? sourceId : null;
  },
};
