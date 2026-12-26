/**
 * 白板随堂测适配器（阶段 2，影子双写）。
 *
 * 映射（优化计划 §9.1）：
 * - 一道白板测验元素 = 一条 activity（`source_type='whiteboard_quiz'`、`source_id=elementId`）；
 * - `item_key=elementId` 的单题（旧表按 `(lesson_id, element_id, student_id)` 唯一）；
 * - 每名学生 = 一条 session，分数沿用旧口径（0 / 100，首次提交即定分）。
 *
 * 答案键只写 `answer_items.answer_key_json`；`payload_json` 只保留题干与选项，
 * 明确剔除 `correctIndex` / `correctAnswer` —— 镜像表不能成为新的答案泄露面。
 * 提交后可见答案（旧接口回传 `correctIndex`）用 `reveal_policy_json` 表达。
 */
import type Database from 'better-sqlite3';
import { resolveCorrectIndex, readQuizOptions } from '../../../../packages/core/whiteboard/quiz-answer.js';
import { ensureAnswerActivityBinding } from '../answer-service.js';
import { ensureMirrorItems, replaceMirrorResponses, upsertMirrorSession } from '../answer-mirror.js';

export interface QuizSubmitMirrorInput {
  lessonId: string;
  elementId: string;
  studentId: string;
  answer: unknown;
  score: number;
  isCorrect: boolean;
  submittedAt?: number;
}

interface ElementMirrorRow {
  data: string | null;
}

function readQuizPayload(raw: string | null): { question: string; options: string[]; answerKey: unknown } {
  if (!raw) return { question: '', options: [], answerKey: null };
  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch {
    data = {};
  }

  const options = readQuizOptions(data);
  const correctIndex = resolveCorrectIndex(data);
  const rawQuestion =
    typeof data.question === 'string' ? data.question : typeof data.title === 'string' ? data.title : '';
  return {
    question: rawQuestion.trim().slice(0, 200),
    options,
    answerKey: correctIndex === null ? null : { correctIndex, correctAnswer: options[correctIndex] ?? null },
  };
}

/** 写一次随堂测提交镜像。调用方负责包在 `withAnswerMirror` 里。 */
export function writeQuizSubmitMirror(db: Database.Database, input: QuizSubmitMirrorInput): void {
  const element = db
    .prepare('SELECT data FROM whiteboard_elements WHERE id = ? AND lesson_id = ?')
    .get(input.elementId, input.lessonId) as ElementMirrorRow | undefined;
  if (!element) return;

  const now = input.submittedAt ?? Date.now();
  const { question, options, answerKey } = readQuizPayload(element.data);

  const run = db.transaction(() => {
    const binding = ensureAnswerActivityBinding(db, {
      sourceType: 'whiteboard_quiz',
      sourceId: input.elementId,
      title: question || '白板随堂测',
      adapter: 'quiz',
      lessonId: input.lessonId,
      gradingPolicy: 'auto',
      submitPolicy: 'first_wins',
      identityMode: 'named',
      revealPolicy: { afterSubmit: 'answer_index', analysis: true },
      config: { question },
      now,
    });
    if (!binding.ok) throw new Error(`activity binding failed: ${binding.code}`);

    ensureMirrorItems(
      db,
      binding.value.id,
      [
        {
          itemKey: input.elementId,
          ordinal: 0,
          type: 'choice',
          payload: { question, options },
          answerKey: answerKey ?? undefined,
          maxScore: 100,
        },
      ],
      now,
    );

    const session = upsertMirrorSession(db, {
      activityId: binding.value.id,
      studentId: input.studentId,
      submittedAt: now,
      score: input.score,
      maxScore: 100,
      now,
    });

    replaceMirrorResponses(
      db,
      session.id,
      [
        {
          itemKey: input.elementId,
          response: { answer: input.answer ?? null },
          score: input.score,
          isCorrect: input.isCorrect,
          updatedAt: now,
        },
      ],
      now,
    );
  });
  run();
}
