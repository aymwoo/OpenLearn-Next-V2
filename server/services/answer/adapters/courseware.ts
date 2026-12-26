/**
 * 互动课件投影适配器（阶段 4，只读）。
 *
 * `courseware_attempt` + `submission_result` 仍是事实源（优化计划 §9.3 课件条目）：
 * 本适配器只投影成绩与完成度，不写任何新表行。
 *
 * - 活动粒度 = `<coursewareId>:<lessonId|global>`（课件按课节聚合，禁止全局聚合）；
 * - 会话粒度 = `courseware_attempt.id`，投影 id 为 `proj:courseware:<attemptId>`；
 * - 两个伪项：`score`（`submission_result.score`）与 `completion`。
 */
import type Database from 'better-sqlite3';
import type { AnswerActivityDto, AnswerSessionStatus } from '../../../../packages/core/answer-contract/index.js';
import type { AnswerProjectionAdapter, ProjectedActivitySeed, ProjectedSubmission } from '../projection-types.js';

interface CoursewareRow {
  id: string;
  name: string;
  uploader_id: string | null;
}

interface AttemptRow {
  id: string;
  student_id: string;
  started_at: number;
  finished_at: number | null;
  status: string;
  score: number | null;
  completion: number | null;
  comment: string | null;
}

/** 缺省课节的活动后缀；`<coursewareId>:global` 表示「未归属课节」。 */
export const COURSEWARE_GLOBAL_LESSON = 'global';

export function makeCoursewareSourceId(coursewareId: string, lessonId: string | null | undefined): string {
  return `${coursewareId}:${lessonId && lessonId.trim() ? lessonId.trim() : COURSEWARE_GLOBAL_LESSON}`;
}

function splitSourceId(sourceId: string): { coursewareId: string; lessonId: string | null } {
  const index = sourceId.indexOf(':');
  if (index <= 0) return { coursewareId: sourceId, lessonId: null };
  const lessonId = sourceId.slice(index + 1).trim();
  return {
    coursewareId: sourceId.slice(0, index),
    lessonId: lessonId && lessonId !== COURSEWARE_GLOBAL_LESSON ? lessonId : null,
  };
}

function mapAttemptStatus(raw: string, finishedAt: number | null): AnswerSessionStatus {
  if (raw === 'graded') return 'graded';
  if (raw === 'submitted' || raw === 'completed' || finishedAt) return 'submitted';
  return 'in_progress';
}

export const coursewareProjectionAdapter: AnswerProjectionAdapter = {
  sourceType: 'courseware',
  adapterId: 'courseware',

  resolveActivity(db, sourceId): ProjectedActivitySeed | null {
    const { coursewareId, lessonId } = splitSourceId(sourceId);
    const row = db.prepare('SELECT id, name, uploader_id FROM courseware WHERE id = ?').get(coursewareId) as
      CoursewareRow | undefined;
    if (!row) return null;
    return {
      sourceId,
      title: row.name?.trim() || '互动课件',
      lessonId,
      classId: null,
      classroomSessionId: null,
      runId: null,
      status: 'open',
      identityMode: 'named',
      gradingPolicy: 'auto',
      submitPolicy: 'replace',
      revealPolicy: {},
      config: { coursewareId, lessonId },
      createdBy: row.uploader_id || null,
    };
  },

  collectSubmissions(db, activity: AnswerActivityDto): ProjectedSubmission[] {
    const { coursewareId, lessonId } = splitSourceId(activity.sourceId);
    const lessonClause = lessonId ? 'AND a.lesson_id = ?' : "AND (a.lesson_id IS NULL OR a.lesson_id = '')";
    const args: unknown[] = [coursewareId];
    if (lessonId) args.push(lessonId);

    const rows = db
      .prepare(
        `SELECT a.id, a.student_id, a.started_at, a.finished_at, a.status,
                r.score, r.completion, r.comment
           FROM courseware_attempt a
           LEFT JOIN submission_result r ON r.attempt_id = a.id
          WHERE a.courseware_id = ? ${lessonClause}
          ORDER BY a.started_at ASC`,
      )
      .all(...args) as AttemptRow[];

    return rows.map((row) => {
      const status = mapAttemptStatus(row.status, row.finished_at);
      return {
        nativeSessionId: row.id,
        studentId: row.student_id,
        attemptNo: 1,
        status,
        startedAt: row.started_at,
        submittedAt: status === 'in_progress' ? null : (row.finished_at ?? row.started_at),
        score: row.score,
        maxScore: null,
        updatedAt: row.finished_at ?? row.started_at,
        responses: [
          {
            itemKey: 'score',
            response: { score: row.score, comment: row.comment },
            score: row.score,
            isCorrect: null,
          },
          {
            itemKey: 'completion',
            response: { completion: row.completion },
            score: null,
            isCorrect: null,
          },
        ],
      };
    });
  },

  resolveSourceIdBySession(db, nativeSessionId): string | null {
    const row = db
      .prepare('SELECT courseware_id, lesson_id FROM courseware_attempt WHERE id = ?')
      .get(nativeSessionId) as { courseware_id: string; lesson_id: string | null } | undefined;
    if (!row) return null;
    return makeCoursewareSourceId(row.courseware_id, row.lesson_id);
  },
};
