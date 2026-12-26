/**
 * 投票适配器（阶段 2，影子双写）。
 *
 * 映射（优化计划 §9.1）：
 * - 一次投票 = 一条 activity（`source_type='poll'`、`source_id=classroom_quick_polls.id`）；
 * - 每个选项 = 一条 item（`item_key` 用选项值，和旧 `selected_option` 对齐）；
 * - 每名学生 = 一条 session（`attempt_no=1`，改票是覆盖而不是新增 attempt）；
 * - 当前选择 = 一条 response（`item_key=选项值`），改票时旧选项的行会被删除。
 *
 * 旧表的正确选项存在 `classroom_quick_polls.correct_option`：这里只写进
 * `answer_items.answer_key_json`（服务端可读），不进 `payload_json`，避免镜像表
 * 比旧接口更早把答案泄露给学生。
 */
import type Database from 'better-sqlite3';
import { ensureAnswerActivityBinding } from '../answer-service.js';
import { ensureMirrorItems, replaceMirrorResponses, upsertMirrorSession } from '../answer-mirror.js';

export interface PollVoteMirrorInput {
  pollId: string;
  lessonId: string;
  classroomSessionId: string;
  classId?: string | null;
  studentId: string;
  option: string;
  votedAt?: number;
}

interface PollMirrorRow {
  session_id: string;
  lesson_id: string;
  title: string | null;
  question_type: string | null;
  options_json: string | null;
  correct_option: string | null;
}

export function parsePollMirrorOptions(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => (typeof item === 'string' ? item : String(item)));
  } catch {
    return [];
  }
}

/** 写一次投票镜像。调用方负责放在 `withAnswerMirror` 里（异常会被吞掉）。 */
export function writePollVoteMirror(db: Database.Database, input: PollVoteMirrorInput): void {
  const poll = db
    .prepare(
      `SELECT session_id, lesson_id, title, question_type, options_json, correct_option
         FROM classroom_quick_polls WHERE id = ?`,
    )
    .get(input.pollId) as PollMirrorRow | undefined;
  if (!poll) return;

  const now = input.votedAt ?? Date.now();
  const options = parsePollMirrorOptions(poll.options_json);
  const correctOption = poll.correct_option ? String(poll.correct_option) : null;
  const hasAnswerKey = correctOption !== null;

  const run = db.transaction(() => {
    const binding = ensureAnswerActivityBinding(db, {
      sourceType: 'poll',
      sourceId: input.pollId,
      title: poll.title?.trim() || '极速投票',
      adapter: 'poll',
      lessonId: input.lessonId || poll.lesson_id,
      classId: input.classId ?? null,
      classroomSessionId: input.classroomSessionId || poll.session_id,
      gradingPolicy: hasAnswerKey ? 'auto' : 'none',
      submitPolicy: 'replace',
      identityMode: 'named',
      config: { questionType: poll.question_type ?? null },
      now,
    });
    if (!binding.ok) throw new Error(`activity binding failed: ${binding.code}`);

    ensureMirrorItems(
      db,
      binding.value.id,
      options.map((option, index) => ({
        itemKey: option,
        ordinal: index,
        type: 'choice' as const,
        payload: { label: option, index },
        answerKey: hasAnswerKey && option === correctOption ? { correct: true } : undefined,
        maxScore: 1,
      })),
      now,
    );

    const isCorrect = hasAnswerKey ? input.option === correctOption : null;
    const session = upsertMirrorSession(db, {
      activityId: binding.value.id,
      studentId: input.studentId,
      submittedAt: now,
      score: isCorrect === null ? null : isCorrect ? 1 : 0,
      maxScore: hasAnswerKey ? 1 : null,
      now,
    });
    replaceMirrorResponses(
      db,
      session.id,
      [
        {
          itemKey: input.option,
          response: { option: input.option },
          score: isCorrect === null ? null : isCorrect ? 1 : 0,
          isCorrect,
          updatedAt: now,
        },
      ],
      now,
    );
  });
  run();
}

/**
 * 关票镜像：只把 activity 状态同步为 `closed`。
 *
 * 阶段 2 的读路径仍是旧表，这里提前同步状态是为了让阶段 3 切读时不会看到
 * 「旧投票已关闭、新活动仍 open」的错位。没有 activity 绑定（开关曾关闭）时是 no-op。
 */
export function writePollCloseMirror(db: Database.Database, pollId: string, now = Date.now()): void {
  db.prepare(
    `UPDATE answer_activities
        SET status = 'closed', updated_at = ?
      WHERE source_type = 'poll' AND source_id = ? AND status <> 'closed'`,
  ).run(now, pollId);
}
