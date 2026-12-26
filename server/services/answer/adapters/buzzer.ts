/**
 * 抢答投影适配器（阶段 4，只读）。
 *
 * 映射（优化计划 §9.1）：
 * - 一次抢答 = 一条 activity（`source_type='buzzer'`、`source_id=classroom_buzzers.id`）；
 * - 旧表本身只记「唯一赢家」，没有逐生会话，因此投影只产出 0 或 1 条提交；
 * - `item_key='buzz'`，响应里带响应时延；`submit_policy='single_winner'`。
 *
 * 写路径（buzz / reset）保持旧实现不动，本适配器只在 `read=unified` 时被调用。
 */
import type Database from 'better-sqlite3';
import type { AnswerActivityDto } from '../../../../packages/core/answer-contract/index.js';
import type { AnswerProjectionAdapter, ProjectedActivitySeed, ProjectedSubmission } from '../projection-types.js';

interface BuzzerRow {
  id: string;
  session_id: string;
  lesson_id: string;
  title: string | null;
  status: string | null;
  winner_student_id: string | null;
  winner_student_name: string | null;
  winner_response_time_ms: number | null;
  created_at: number;
}

const BUZZ_ITEM_KEY = 'buzz';

/** 投影会话的 nativeId：`<buzzerId>#<winnerStudentId>`（旧表没有会话主键）。 */
function makeNativeSessionId(buzzerId: string, studentId: string): string {
  return `${buzzerId}#${studentId}`;
}

function readBuzzerRow(db: Database.Database, buzzerId: string): BuzzerRow | undefined {
  return db
    .prepare(
      `SELECT id, session_id, lesson_id, title, status, winner_student_id, winner_student_name,
              winner_response_time_ms, created_at
         FROM classroom_buzzers WHERE id = ?`,
    )
    .get(buzzerId) as BuzzerRow | undefined;
}

export const buzzerProjectionAdapter: AnswerProjectionAdapter = {
  sourceType: 'buzzer',
  adapterId: 'buzzer',

  resolveActivity(db, sourceId): ProjectedActivitySeed | null {
    const row = readBuzzerRow(db, sourceId);
    if (!row) return null;
    const classroom = db.prepare('SELECT class_id FROM classroom_sessions WHERE id = ?').get(row.session_id) as
      { class_id: string | null } | undefined;
    return {
      sourceId: row.id,
      title: row.title?.trim() || '课堂抢答',
      lessonId: row.lesson_id || null,
      classId: classroom?.class_id ?? null,
      classroomSessionId: row.session_id || null,
      runId: null,
      // 旧表 `LOCKED` = 已有赢家，等价于活动已关闭；`READY` 仍可抢。
      status: row.status === 'LOCKED' ? 'closed' : 'open',
      identityMode: 'named',
      gradingPolicy: 'none',
      submitPolicy: 'single_winner',
      revealPolicy: {},
      config: { nativeStatus: row.status ?? null },
    };
  },

  collectSubmissions(db, activity: AnswerActivityDto): ProjectedSubmission[] {
    const row = readBuzzerRow(db, activity.sourceId);
    if (!row?.winner_student_id) return [];
    return [
      {
        nativeSessionId: makeNativeSessionId(row.id, row.winner_student_id),
        studentId: row.winner_student_id,
        attemptNo: 1,
        status: 'submitted',
        startedAt: row.created_at,
        submittedAt: row.created_at + Math.max(0, Number(row.winner_response_time_ms) || 0),
        score: null,
        maxScore: null,
        updatedAt: row.created_at + Math.max(0, Number(row.winner_response_time_ms) || 0),
        responses: [
          {
            itemKey: BUZZ_ITEM_KEY,
            response: {
              won: true,
              studentName: row.winner_student_name ?? null,
              responseTimeMs: row.winner_response_time_ms ?? null,
            },
            score: null,
            isCorrect: null,
          },
        ],
      },
    ];
  },

  resolveSourceIdBySession(_db, nativeSessionId): string | null {
    const index = nativeSessionId.lastIndexOf('#');
    return index > 0 ? nativeSessionId.slice(0, index) : null;
  },
};
