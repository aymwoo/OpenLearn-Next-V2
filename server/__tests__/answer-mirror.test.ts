/**
 * 统一答题通道 · 阶段 2 影子双写与对账（服务层）。
 *
 * 覆盖四件事：
 * 1. 准入：默认全关、来源写模式、采样、非法配置 fail-closed；
 * 2. 镜像：投票改票覆盖、通票逐字段、随堂测分数/答案；
 * 3. 幂等：重复镜像不新增会话、response 先删后插；
 * 4. 对账：一致时零差异，篡改旧表后能报出具体字段。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMigrationsFromDirectory, runMigrations } from '../utils/migrate.js';
import {
  DEFAULT_ANSWER_CHANNEL_POLICY,
  RuntimePolicyError,
  normalizeAnswerChannelPolicyInput,
  resolveAnswerChannelPolicy,
  setRuntimePolicies,
} from '../services/runtime-policies.js';
import { evaluateAnswerMirrorGate, withAnswerMirror } from '../services/answer/answer-mirror.js';
import { writePollVoteMirror } from '../services/answer/adapters/poll.js';
import { writeExitTicketMirror } from '../services/answer/adapters/exit-ticket.js';
import { writeQuizSubmitMirror } from '../services/answer/adapters/quiz.js';
import { reconcileAnswerChannel } from '../services/answer/answer-reconcile.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
const NOW = 1_700_000_000_000;

const IDs = {
  lesson: 'les-mirror-1',
  session: 'cs-mirror-1',
  poll: 'poll-mirror-1',
  element: 'el-mirror-1',
  studentA: 'stu-mirror-a',
  studentB: 'stu-mirror-b',
};

function enableShadow(db: Database.Database, sources: Array<'poll' | 'exit_ticket' | 'whiteboard_quiz'>): void {
  setRuntimePolicies(db, {
    answerChannel: {
      mode: 'shadow',
      sources: Object.fromEntries(sources.map((source) => [source, { write: 'shadow' as const }])),
    },
  });
}

function seedPoll(db: Database.Database, pollId = IDs.poll): void {
  db.prepare(
    `INSERT INTO classroom_quick_polls
       (id, session_id, lesson_id, question_type, title, options_json, correct_option, status, created_at)
     VALUES (?, ?, ?, 'ABCD', '镜像投票', '["A","B"]', 'A', 'ACTIVE', ?)`,
  ).run(pollId, IDs.session, IDs.lesson, NOW);
}

function seedVote(db: Database.Database, pollId: string, studentId: string, option: string): void {
  db.prepare(
    `INSERT INTO classroom_poll_votes (id, poll_id, student_id, student_name, selected_option, voted_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(poll_id, student_id) DO UPDATE SET
       selected_option = excluded.selected_option, voted_at = excluded.voted_at`,
  ).run(`vote-${pollId}-${studentId}`, pollId, studentId, studentId, option, NOW);
}

function seedExitTicket(db: Database.Database, studentId: string, rating: number): void {
  db.prepare(
    `INSERT INTO classroom_exit_tickets
       (id, session_id, lesson_id, student_id, student_name, rating, puzzled_concept, feedback,
        created_at, core_answer, is_correct, tier_level, challenge_answer)
     VALUES (?, ?, ?, ?, ?, ?, '卡在第二步', '再讲一次', ?, 'B', 1, 'passed', '挑战作答')
     ON CONFLICT(session_id, student_id) DO UPDATE SET rating = excluded.rating`,
  ).run(`ticket-${studentId}`, IDs.session, IDs.lesson, studentId, studentId, rating, NOW);
}

function seedQuiz(db: Database.Database, studentId: string): void {
  db.prepare(
    `INSERT INTO lesson_quiz_submissions
       (id, lesson_id, element_id, student_id, student_name, answer, score, is_correct, time_spent_ms, submitted_at)
     VALUES (?, ?, ?, ?, ?, '1', 100, 1, 1200, ?)
     ON CONFLICT(lesson_id, element_id, student_id) DO UPDATE SET score = excluded.score`,
  ).run(`lqs-${studentId}`, IDs.lesson, IDs.element, studentId, studentId, NOW);
}

function answerRowCounts(db: Database.Database): { activities: number; sessions: number; responses: number } {
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    activities: count('answer_activities'),
    sessions: count('answer_sessions'),
    responses: count('answer_responses'),
  };
}

describe('answer mirror · 准入与配置', () => {
  it('默认全关：mode=off、所有来源 write=legacy、采样 1', () => {
    const policy = resolveAnswerChannelPolicy(null);
    expect(policy.configSource).toBe('default');
    expect(policy.storedValue).toBeNull();
    expect(policy.mode).toBe('off');
    expect(policy.read).toBe('legacy');
    expect(policy.events).toBe('legacy');
    expect(policy.plugins).toBe(false);
    expect(policy.sources.poll).toEqual({ write: 'legacy', read: 'legacy', sampleRate: 1 });
    expect(policy.sources.assessment).toEqual({ write: 'legacy', read: 'projection', sampleRate: 1 });
    expect(DEFAULT_ANSWER_CHANNEL_POLICY.mode).toBe('off');
  });

  it('准入纯函数：off / 非 shadow / 采样未命中 三条拒绝分支', () => {
    expect(evaluateAnswerMirrorGate(DEFAULT_ANSWER_CHANNEL_POLICY, 'poll')).toEqual({
      enabled: false,
      reason: 'mode_off',
    });

    const shadow = normalizeAnswerChannelPolicyInput({ mode: 'shadow' });
    expect(evaluateAnswerMirrorGate(shadow, 'poll')).toEqual({ enabled: false, reason: 'source_not_shadow' });

    const pollShadow = normalizeAnswerChannelPolicyInput({ mode: 'shadow', sources: { poll: { write: 'shadow' } } });
    expect(evaluateAnswerMirrorGate(pollShadow, 'poll', 0.5)).toEqual({ enabled: true, reason: 'enabled' });

    const sampled = normalizeAnswerChannelPolicyInput({
      mode: 'shadow',
      sources: { poll: { write: 'shadow', sampleRate: 0.25 } },
    });
    expect(evaluateAnswerMirrorGate(sampled, 'poll', 0.5)).toEqual({ enabled: false, reason: 'sampled_out' });
    expect(evaluateAnswerMirrorGate(sampled, 'poll', 0.1).enabled).toBe(true);
  });

  it('非法配置 fail-closed：未知字段 / 未知来源 / 越界采样都抛错', () => {
    expect(() => normalizeAnswerChannelPolicyInput({ mode: '开' })).toThrow(RuntimePolicyError);
    expect(() => normalizeAnswerChannelPolicyInput({ unknown: true })).toThrow(/未知字段/);
    expect(() => normalizeAnswerChannelPolicyInput({ sources: { poll2: {} } })).toThrow(/未知来源/);
    expect(() => normalizeAnswerChannelPolicyInput({ sources: { poll: { sampleRate: 2 } } })).toThrow(/0–1/);
    expect(() => normalizeAnswerChannelPolicyInput(null)).toThrow(RuntimePolicyError);
  });
});

describe('answer mirror · 三条通道写入与对账', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db, loadMigrationsFromDirectory(MIGRATIONS_DIR));
    db.prepare(
      `INSERT INTO whiteboard_elements (id, lesson_id, type, data, created_at) VALUES (?, ?, 'quiz', ?, ?)`,
    ).run(
      IDs.element,
      IDs.lesson,
      JSON.stringify({ question: '镜像随堂测', options: ['A', 'B'], correctIndex: 1 }),
      NOW,
    );
  });

  afterEach(() => {
    db.close();
  });

  it('开关关闭：镜像完全跳过，answer_* 一行不写（旧行为不变）', () => {
    seedPoll(db);
    seedVote(db, IDs.poll, IDs.studentA, 'A');

    const mirrored = withAnswerMirror(db, 'poll', () =>
      writePollVoteMirror(db, {
        pollId: IDs.poll,
        lessonId: IDs.lesson,
        classroomSessionId: IDs.session,
        studentId: IDs.studentA,
        option: 'A',
        votedAt: NOW,
      }),
    );

    expect(mirrored).toBe(false);
    expect(answerRowCounts(db)).toEqual({ activities: 0, sessions: 0, responses: 0 });
  });

  it('开关打开：投票写入、改票覆盖、重复镜像幂等、对账零差异', () => {
    seedPoll(db);
    seedVote(db, IDs.poll, IDs.studentA, 'A');
    enableShadow(db, ['poll']);

    const mirror = (option: string) =>
      withAnswerMirror(db, 'poll', () =>
        writePollVoteMirror(db, {
          pollId: IDs.poll,
          lessonId: IDs.lesson,
          classroomSessionId: IDs.session,
          studentId: IDs.studentA,
          option,
          votedAt: NOW,
        }),
      );

    expect(mirror('A')).toBe(true);
    expect(answerRowCounts(db)).toEqual({ activities: 1, sessions: 1, responses: 1 });

    // 改票：旧表覆盖，镜像也应是覆盖（不新增 session / 不残留旧选项）
    seedVote(db, IDs.poll, IDs.studentA, 'B');
    expect(mirror('B')).toBe(true);
    expect(answerRowCounts(db)).toEqual({ activities: 1, sessions: 1, responses: 1 });
    const responses = db.prepare('SELECT item_key FROM answer_responses ORDER BY item_key').all() as {
      item_key: string;
    }[];
    expect(responses.map((row) => row.item_key)).toEqual(['B']);

    // 重复镜像同一状态：activity/item/session 都不新增
    expect(mirror('B')).toBe(true);
    expect(answerRowCounts(db)).toEqual({ activities: 1, sessions: 1, responses: 1 });

    const report = reconcileAnswerChannel(db, { source: 'poll' });
    expect(report.legacyCount).toBe(1);
    expect(report.unifiedCount).toBe(1);
    expect(report.matched).toBe(1);
    expect(report.differences).toEqual([]);
    expect(report.truncated).toBe(false);
  });

  it('对账能报出差异：漏镜像 / 选项不一致', () => {
    seedPoll(db);
    seedVote(db, IDs.poll, IDs.studentA, 'A');
    seedVote(db, IDs.poll, IDs.studentB, 'B');
    enableShadow(db, ['poll']);

    // 只镜像 A，B 漏掉 → missing_in_unified
    withAnswerMirror(db, 'poll', () =>
      writePollVoteMirror(db, {
        pollId: IDs.poll,
        lessonId: IDs.lesson,
        classroomSessionId: IDs.session,
        studentId: IDs.studentA,
        option: 'A',
        votedAt: NOW,
      }),
    );

    let report = reconcileAnswerChannel(db, { source: 'poll' });
    expect(report.legacyCount).toBe(2);
    expect(report.matched).toBe(1);
    expect(report.differences).toEqual([
      expect.objectContaining({ kind: 'missing_in_unified', studentId: IDs.studentB }),
    ]);

    // 镜像 B 后再把新表选项改错 → value_mismatch
    withAnswerMirror(db, 'poll', () =>
      writePollVoteMirror(db, {
        pollId: IDs.poll,
        lessonId: IDs.lesson,
        classroomSessionId: IDs.session,
        studentId: IDs.studentB,
        option: 'B',
        votedAt: NOW,
      }),
    );
    db.prepare("UPDATE answer_responses SET item_key = 'A' WHERE item_key = 'B'").run();
    report = reconcileAnswerChannel(db, { source: 'poll' });
    expect(report.differences).toEqual([
      expect.objectContaining({ kind: 'value_mismatch', studentId: IDs.studentB, field: 'selected_option' }),
    ]);
  });

  it('结课通票：core/challenge 与表单字段逐项可对账', () => {
    seedExitTicket(db, IDs.studentA, 4);
    enableShadow(db, ['exit_ticket']);

    withAnswerMirror(db, 'exit_ticket', () =>
      writeExitTicketMirror(db, {
        classroomSessionId: IDs.session,
        lessonId: IDs.lesson,
        studentId: IDs.studentA,
        rating: 4,
        puzzledConcept: '卡在第二步',
        feedback: '再讲一次',
        coreAnswer: 'B',
        isCorrect: true,
        tierLevel: 'passed',
        challengeAnswer: '挑战作答',
        submittedAt: NOW,
      }),
    );

    let report = reconcileAnswerChannel(db, { source: 'exit_ticket', sourceId: IDs.session });
    expect(report.matched).toBe(1);
    expect(report.differences).toEqual([]);

    // 旧表被改（教师补评语）后，新表未同步 → 报 core.feedback 差异
    db.prepare('UPDATE classroom_exit_tickets SET feedback = ? WHERE student_id = ?').run('新评语', IDs.studentA);
    report = reconcileAnswerChannel(db, { source: 'exit_ticket', sourceId: IDs.session });
    expect(report.differences).toEqual([
      expect.objectContaining({ kind: 'value_mismatch', studentId: IDs.studentA, field: 'core.feedback' }),
    ]);
  });

  it('白板随堂测：分数/答案镜像，payload 不含答案键', () => {
    seedQuiz(db, IDs.studentA);
    enableShadow(db, ['whiteboard_quiz']);

    withAnswerMirror(db, 'whiteboard_quiz', () =>
      writeQuizSubmitMirror(db, {
        lessonId: IDs.lesson,
        elementId: IDs.element,
        studentId: IDs.studentA,
        answer: 1,
        score: 100,
        isCorrect: true,
        submittedAt: NOW,
      }),
    );

    const item = db.prepare('SELECT payload_json, answer_key_json FROM answer_items').get() as {
      payload_json: string;
      answer_key_json: string;
    };
    expect(item.payload_json).not.toContain('correctIndex');
    expect(item.payload_json).not.toContain('correctAnswer');
    expect(JSON.parse(item.answer_key_json)).toEqual({ correctIndex: 1, correctAnswer: 'B' });

    const report = reconcileAnswerChannel(db, { source: 'whiteboard_quiz', sourceId: IDs.element });
    expect(report.matched).toBe(1);
    expect(report.differences).toEqual([]);
  });

  it('镜像写入抛错时只记日志，不向调用方抛出（旧接口不受影响）', () => {
    const errors: unknown[] = [];
    // 未迁移的库缺 answer_activities：writer 内部会抛，withAnswerMirror 必须吞掉
    const broken = new Database(':memory:');
    const mirrored = withAnswerMirror(
      broken as unknown as Database.Database,
      'poll',
      () => {
        throw new Error('mirror boom');
      },
      {
        policy: normalizeAnswerChannelPolicyInput({ mode: 'shadow', sources: { poll: { write: 'shadow' } } }),
        logger: (_message, error) => errors.push(error),
      },
    );
    broken.close();
    expect(mirrored).toBe(false);
    expect(errors).toHaveLength(1);
  });
});
