/**
 * 结课通票适配器（阶段 2，影子双写）。
 *
 * 映射（优化计划 §9.1）：
 * - 一轮通票 = 一条 activity（`source_type='exit_ticket'`、`source_id=classroom_sessions.id`）；
 * - 每名学生 = 一条 session（`UNIQUE(session_id, student_id)` → `(activity, student, attempt 1)`）；
 * - `core_answer` / `challenge_answer` = 两条 response（`item_key='core' / 'challenge'`）；
 * - `rating` / `puzzled_concept` / `tier_level` 没有独立列，随 `core` 的
 *   `response_json` 一起保留，`feedback` 写进 `answer_responses.feedback`。
 *
 * 旧路由的写法是 UPSERT（同一学生重复提交覆盖），因此 session 用覆盖语义，
 * response 先删后插 —— 与旧表逐行可对账（见 answer-reconcile.ts）。
 */
import type Database from 'better-sqlite3';
import { ensureAnswerActivityBinding } from '../answer-service.js';
import { ensureMirrorItems, replaceMirrorResponses, upsertMirrorSession } from '../answer-mirror.js';

export interface ExitTicketMirrorInput {
  classroomSessionId: string;
  lessonId: string;
  classId?: string | null;
  studentId: string;
  rating: unknown;
  puzzledConcept: unknown;
  feedback: unknown;
  coreAnswer: unknown;
  isCorrect: boolean;
  tierLevel: unknown;
  challengeAnswer: unknown;
  submittedAt?: number;
}

/** 写一次结课通票镜像。调用方负责包在 `withAnswerMirror` 里。 */
export function writeExitTicketMirror(db: Database.Database, input: ExitTicketMirrorInput): void {
  const now = input.submittedAt ?? Date.now();

  const run = db.transaction(() => {
    const binding = ensureAnswerActivityBinding(db, {
      sourceType: 'exit_ticket',
      sourceId: input.classroomSessionId,
      title: '结课通票',
      adapter: 'exit_ticket',
      lessonId: input.lessonId,
      classId: input.classId ?? null,
      classroomSessionId: input.classroomSessionId,
      gradingPolicy: 'auto',
      submitPolicy: 'replace',
      identityMode: 'named',
      now,
    });
    if (!binding.ok) throw new Error(`activity binding failed: ${binding.code}`);

    ensureMirrorItems(
      db,
      binding.value.id,
      [
        { itemKey: 'core', ordinal: 0, type: 'text', payload: { label: '核心问题' }, maxScore: 1 },
        { itemKey: 'challenge', ordinal: 1, type: 'text', payload: { label: '挑战题' }, maxScore: 0 },
      ],
      now,
    );

    const session = upsertMirrorSession(db, {
      activityId: binding.value.id,
      studentId: input.studentId,
      submittedAt: now,
      score: input.isCorrect ? 1 : 0,
      maxScore: 1,
      now,
    });

    replaceMirrorResponses(
      db,
      session.id,
      [
        {
          itemKey: 'core',
          response: {
            answer: input.coreAnswer ?? null,
            rating: input.rating ?? null,
            puzzledConcept: input.puzzledConcept ?? null,
            tierLevel: input.tierLevel ?? null,
          },
          score: input.isCorrect ? 1 : 0,
          isCorrect: input.isCorrect,
          feedback: typeof input.feedback === 'string' ? input.feedback : null,
          updatedAt: now,
        },
        {
          itemKey: 'challenge',
          response: { answer: input.challengeAnswer ?? null },
          updatedAt: now,
        },
      ],
      now,
    );
  });
  run();
}
