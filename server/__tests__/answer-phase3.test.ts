/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 统一答题通道 · 阶段 3（统一读面 / 事件收口 / 补数 / reveal 裁剪）。
 *
 * 覆盖：
 * 1. 三条通道（投票 / 通票 / 白板随堂测）在 `mode=shadow + read=unified + events=dual`
 *    下产生 `answer.*` 事件，且事件载荷不含作答内容与答案键；
 * 2. 教师读面 summary / submissions / export 与旧表逐条一致；`read=legacy` 时整组 404；
 * 3. `GET /api/answer-sessions/:id` 按 `reveal_policy.afterSubmit` 裁剪分数 / 对错；
 * 4. `reconcile --apply` 补写历史 sessions/responses 后对账收敛到 0 差异；
 *    匿名口径：旧表空 `student_id` 跳过（不伪造匿名键）。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerClassroomRoutes } from '../routes/classroom.js';
import { registerLessonsRoutes } from '../routes/lessons.js';
import { registerAnswerRoutes } from '../routes/answers.js';
import { ClassroomRuntimeService } from '../services/classroom-runtime-service.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { setRuntimePolicies } from '../services/runtime-policies.js';
import { ensureTestSchema } from './helpers/test-schema.js';
import { resetAnswerChannelMetricsForTests } from '../services/answer/answer-metrics.js';

const NOW = Date.now();

const ids = {
  classA: 'cls-ans3-a',
  lessonA: 'les-ans3-a',
  sessionA: 'cs-ans3-a',
  lessonB: 'les-ans3-b',
  sessionB: 'cs-ans3-b',
  elementB: 'el-ans3-b',
  pollB: 'poll-ans3-backfill',
  pollC: 'poll-ans3-anon',
  teacherA: 'usr-ans3-ta',
  admin: 'usr-ans3-admin',
  studentA: 'stu-ans3-a',
  studentB: 'stu-ans3-b',
};

const tokens = {
  teacherA: 'tok-ans3-ta',
  admin: 'tok-ans3-admin',
  studentA: 'tok-ans3-sa',
  studentB: 'tok-ans3-sb',
};

let server: Server;
let baseUrl: string;

const db = kernelContainer.db;
const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });
const jsonHeaders = (token: string) => ({ 'Content-Type': 'application/json', ...cookie(token) });
const post = (urlPath: string, token: string, body?: Record<string, unknown>) =>
  fetch(`${baseUrl}${urlPath}`, { method: 'POST', headers: jsonHeaders(token), body: JSON.stringify(body ?? {}) });
const get = (urlPath: string, token: string) => fetch(`${baseUrl}${urlPath}`, { headers: cookie(token) });

function setChannelPolicy(patch: Record<string, unknown>): void {
  setRuntimePolicies(db, { answerChannel: patch as any });
}

function answerEventTypes(activityId: string): string[] {
  return (
    db.prepare('SELECT event_type FROM answer_events WHERE activity_id = ? ORDER BY seq ASC').all(activityId) as {
      event_type: string;
    }[]
  ).map((row) => row.event_type);
}

function activityIdOf(sourceType: string, sourceId: string): string {
  const row = db
    .prepare('SELECT id FROM answer_activities WHERE source_type = ? AND source_id = ?')
    .get(sourceType, sourceId) as { id: string } | undefined;
  if (!row) throw new Error(`activity not found: ${sourceType}/${sourceId}`);
  return row.id;
}

async function reconcile(source: string, sourceId?: string): Promise<any> {
  const query = sourceId ? `?source=${source}&sourceId=${encodeURIComponent(sourceId)}` : `?source=${source}`;
  const res = await get(`/api/admin/answer-channel/reconcile${query}`, tokens.admin);
  expect(res.status).toBe(200);
  return ((await res.json()) as any).report;
}

beforeAll(async () => {
  ensureTestSchema();

  const app = express();
  app.use(express.json());
  const ctx = {
    app,
    io: { to: () => ({ emit: () => {} }) },
    loginLimiter: null,
    aiLimiter: null,
    activityRegistry: null,
    lessonActiveSegments: new Map(),
  } as any;

  registerClassroomRoutes(ctx, new ClassroomRuntimeService(db));
  registerLessonsRoutes(ctx);
  registerAnswerRoutes(ctx);

  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const exp = NOW + 3_600_000;
  const insertClient = db.prepare(
    'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
  );
  insertClient.run(tokens.teacherA, JSON.stringify({ userId: ids.teacherA, role: 'teacher' }), NOW, exp);
  insertClient.run(tokens.admin, JSON.stringify({ userId: ids.admin, role: 'administrator' }), NOW, exp);
  insertClient.run(
    tokens.studentA,
    JSON.stringify({ userId: ids.studentA, studentId: ids.studentA, role: 'student' }),
    NOW,
    exp,
  );
  insertClient.run(
    tokens.studentB,
    JSON.stringify({ userId: ids.studentB, studentId: ids.studentB, role: 'student' }),
    NOW,
    exp,
  );

  const insertUser = db.prepare(
    'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertUser.run(ids.teacherA, 'ans3_ta', 'x', 'teacher', '阶段3教师', NOW);
  insertUser.run(ids.admin, 'ans3_admin', 'x', 'administrator', '阶段3管理员', NOW);
  insertUser.run(ids.studentA, 'ans3_sa', 'x', 'student', '阶段3学生甲', NOW);
  insertUser.run(ids.studentB, 'ans3_sb', 'x', 'student', '阶段3学生乙', NOW);

  db.prepare('INSERT OR REPLACE INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
    ids.classA,
    '阶段3班',
    ids.teacherA,
    NOW,
  );
  const insertStudent = db.prepare(
    'INSERT OR REPLACE INTO students (id, name, student_number, created_at) VALUES (?, ?, ?, ?)',
  );
  insertStudent.run(ids.studentA, '阶段3学生甲', 'ans3-sa', NOW);
  insertStudent.run(ids.studentB, '阶段3学生乙', 'ans3-sb', NOW);
  const enroll = db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)');
  enroll.run(ids.classA, ids.studentA, NOW);
  enroll.run(ids.classA, ids.studentB, NOW);

  const insertLesson = db.prepare(
    'INSERT OR REPLACE INTO lessons (id, title, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  );
  insertLesson.run(ids.lessonA, '阶段3课节A', ids.teacherA, NOW, NOW);
  insertLesson.run(ids.lessonB, '阶段3课节B', ids.teacherA, NOW, NOW);

  const insertSession = db.prepare(
    `INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, started_at)
     VALUES (?, ?, ?, ?, 'IN_CLASS_TEACHING', '4321', ?, ?)
     ON CONFLICT(id) DO UPDATE SET stage = excluded.stage`,
  );
  insertSession.run(ids.sessionA, ids.lessonA, ids.classA, ids.teacherA, NOW, NOW);
  insertSession.run(ids.sessionB, ids.lessonB, ids.classA, ids.teacherA, NOW, NOW);

  db.prepare('DELETE FROM whiteboard_elements WHERE id = ?').run(ids.elementB);
  db.prepare(`INSERT INTO whiteboard_elements (id, lesson_id, type, data, created_at) VALUES (?, ?, 'quiz', ?, ?)`).run(
    ids.elementB,
    ids.lessonB,
    JSON.stringify({ question: '阶段3随堂测', options: ['A', 'B'], correctIndex: 1 }),
    NOW,
  );

  setChannelPolicy({
    mode: 'shadow',
    read: 'unified',
    events: 'dual',
    sources: {
      poll: { write: 'shadow' },
      exit_ticket: { write: 'shadow' },
      whiteboard_quiz: { write: 'shadow' },
    },
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));

  for (const lessonId of [ids.lessonA, ids.lessonB]) {
    const activities = db.prepare('SELECT id FROM answer_activities WHERE lesson_id = ?').all(lessonId) as {
      id: string;
    }[];
    for (const activity of activities) {
      db.prepare(
        'DELETE FROM answer_responses WHERE session_id IN (SELECT id FROM answer_sessions WHERE activity_id = ?)',
      ).run(activity.id);
      db.prepare('DELETE FROM answer_events WHERE activity_id = ?').run(activity.id);
      db.prepare('DELETE FROM answer_sessions WHERE activity_id = ?').run(activity.id);
      db.prepare('DELETE FROM answer_items WHERE activity_id = ?').run(activity.id);
      db.prepare('DELETE FROM answer_activities WHERE id = ?').run(activity.id);
    }
  }
  // 按 source 兜底清理（pollB/C 的 activity lesson_id 可能为空）
  for (const sourceId of [ids.pollB, ids.pollC, ids.elementB, ids.sessionA, ids.sessionB]) {
    const rows = db.prepare('SELECT id FROM answer_activities WHERE source_id = ?').all(sourceId) as { id: string }[];
    for (const row of rows) {
      db.prepare(
        'DELETE FROM answer_responses WHERE session_id IN (SELECT id FROM answer_sessions WHERE activity_id = ?)',
      ).run(row.id);
      db.prepare('DELETE FROM answer_events WHERE activity_id = ?').run(row.id);
      db.prepare('DELETE FROM answer_sessions WHERE activity_id = ?').run(row.id);
      db.prepare('DELETE FROM answer_items WHERE activity_id = ?').run(row.id);
      db.prepare('DELETE FROM answer_activities WHERE id = ?').run(row.id);
    }
  }

  db.prepare('DELETE FROM classroom_poll_votes WHERE poll_id IN (?, ?, ?)').run(ids.pollB, ids.pollC, 'poll-ans3-flow');
  db.prepare('DELETE FROM classroom_quick_polls WHERE id IN (?, ?, ?)').run(ids.pollB, ids.pollC, 'poll-ans3-flow');
  db.prepare('DELETE FROM classroom_exit_tickets WHERE session_id IN (?, ?)').run(ids.sessionA, ids.sessionB);
  db.prepare('DELETE FROM lesson_quiz_submissions WHERE lesson_id IN (?, ?)').run(ids.lessonA, ids.lessonB);
  db.prepare('DELETE FROM whiteboard_elements WHERE id = ?').run(ids.elementB);
  db.prepare('DELETE FROM classroom_sessions WHERE id IN (?, ?)').run(ids.sessionA, ids.sessionB);
  db.prepare('DELETE FROM lessons WHERE id IN (?, ?)').run(ids.lessonA, ids.lessonB);
  db.prepare('DELETE FROM class_students WHERE class_id = ?').run(ids.classA);
  db.prepare('DELETE FROM students WHERE id IN (?, ?)').run(ids.studentA, ids.studentB);
  db.prepare('DELETE FROM classes WHERE id = ?').run(ids.classA);
  db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?, ?)').run(
    tokens.teacherA,
    tokens.admin,
    tokens.studentA,
    tokens.studentB,
  );
  db.prepare('DELETE FROM users WHERE id IN (?, ?, ?, ?)').run(ids.teacherA, ids.admin, ids.studentA, ids.studentB);
  setRuntimePolicies(db, { answerChannel: null });
});

describe('阶段 3 · 三条通道事件收口', () => {
  let pollId = '';
  let exitTicketSessionId = '';
  let quizSessionId = '';

  it('投票：发起 / 投票 / 关闭均写入 answer.* 事件', async () => {
    const created = await post(`/api/classroom/sessions/${ids.lessonA}/quick-poll`, tokens.teacherA, {
      title: '阶段3事件投票',
      options: ['A', 'B'],
      correctOption: 'A',
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as any;
    pollId = String(body.poll.id);
    expect(pollId).toBeTruthy();

    expect(
      (await post(`/api/classroom/sessions/${ids.lessonA}/quick-poll/${pollId}/vote`, tokens.studentA, { option: 'A' }))
        .status,
    ).toBe(200);
    expect(
      (await post(`/api/classroom/sessions/${ids.lessonA}/quick-poll/${pollId}/vote`, tokens.studentB, { option: 'B' }))
        .status,
    ).toBe(200);
    expect(
      (await post(`/api/classroom/sessions/${ids.lessonA}/quick-poll/${pollId}/close`, tokens.teacherA)).status,
    ).toBe(200);

    const activityId = activityIdOf('poll', pollId);
    const types = answerEventTypes(activityId);
    expect(types).toContain('answer.activity_opened');
    expect(types).toContain('answer.progress_updated');
    expect(types).toContain('answer.aggregate_changed');
    expect(types).toContain('answer.activity_closed');

    const payloads = db.prepare('SELECT payload_json FROM answer_events WHERE activity_id = ?').all(activityId) as {
      payload_json: string;
    }[];
    for (const row of payloads) {
      expect(row.payload_json).not.toContain('correctIndex');
      expect(row.payload_json).not.toContain('correctAnswer');
      expect(row.payload_json).not.toContain('"answer"');
    }

    const summary = (await (await get(`/api/answer-activities/${activityId}/summary`, tokens.teacherA)).json()) as any;
    expect(summary.summary).toMatchObject({ participantCount: 2, submittedCount: 2, totalItems: 2 });
    expect(summary.summary.distribution).toEqual(
      expect.arrayContaining([
        { itemKey: 'A', count: 1 },
        { itemKey: 'B', count: 1 },
      ]),
    );
  });

  it('通票 / 随堂测：提交与判分事件落表', async () => {
    expect(
      (
        await post(`/api/classroom/sessions/${ids.lessonA}/exit-ticket`, tokens.studentA, {
          rating: 5,
          coreAnswer: 'B',
          isCorrect: true,
          tierLevel: 'passed',
        })
      ).status,
    ).toBe(200);
    exitTicketSessionId = activityIdOf('exit_ticket', ids.sessionA);

    expect(
      (
        await post(`/api/lessons/${ids.lessonB}/quiz-submit`, tokens.studentB, {
          elementId: ids.elementB,
          answer: 1,
        })
      ).status,
    ).toBe(200);
    const quizActivityId = activityIdOf('whiteboard_quiz', ids.elementB);
    const quizSession = db
      .prepare('SELECT id FROM answer_sessions WHERE activity_id = ? AND student_id = ?')
      .get(quizActivityId, ids.studentB) as { id: string };
    quizSessionId = quizSession.id;

    expect(answerEventTypes(exitTicketSessionId)).toContain('answer.submitted');
    const quizTypes = answerEventTypes(quizActivityId);
    expect(quizTypes).toContain('answer.submitted');
    expect(quizTypes).toContain('answer.graded');
    expect(quizTypes).toContain('answer.aggregate_changed');

    // 对账：三条通道逐条一致
    expect(await reconcile('poll', pollId)).toMatchObject({ legacyCount: 2, matched: 2, differences: [] });
    expect(await reconcile('exit_ticket', ids.sessionA)).toMatchObject({
      legacyCount: 1,
      matched: 1,
      differences: [],
    });
    expect(await reconcile('whiteboard_quiz', ids.elementB)).toMatchObject({
      legacyCount: 1,
      matched: 1,
      differences: [],
    });
  });

  it('教师读面：submissions / export 可用，匿名活动强制去标识', async () => {
    const submissionsRes = await get(`/api/answer-activities/${exitTicketSessionId}/submissions`, tokens.teacherA);
    expect(submissionsRes.status).toBe(200);
    const submissions = (await submissionsRes.json()) as any;
    expect(submissions.submissions).toHaveLength(1);
    expect(submissions.submissions[0]).toMatchObject({ studentId: ids.studentA, status: 'submitted' });
    expect(submissions.submissions[0].responses.map((row: any) => row.itemKey).sort()).toEqual(['challenge', 'core']);

    // 匿名活动：教师读面也不返回 studentId
    db.prepare("UPDATE answer_activities SET identity_mode = 'anonymous' WHERE id = ?").run(exitTicketSessionId);
    const anonymous = (await (
      await get(`/api/answer-activities/${exitTicketSessionId}/submissions`, tokens.teacherA)
    ).json()) as any;
    expect(anonymous.submissions[0].studentId).toBeNull();
    db.prepare("UPDATE answer_activities SET identity_mode = 'named' WHERE id = ?").run(exitTicketSessionId);

    const exportRes = await get(`/api/answer-activities/${exitTicketSessionId}/export?format=csv`, tokens.teacherA);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toContain('text/csv');
    const csvBytes = new Uint8Array(await exportRes.arrayBuffer());
    // UTF-8 BOM（fetch 的 text() 会剥离 BOM，必须按字节断言）
    expect([...csvBytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const csv = new TextDecoder('utf-8').decode(csvBytes);
    expect(csv).toContain(ids.studentA);
    expect(csv).not.toContain('anon_key');

    // 非法 format
    expect(
      (await get(`/api/answer-activities/${exitTicketSessionId}/export?format=xlsx`, tokens.teacherA)).status,
    ).toBe(400);
    // 学生无权读教师读面
    expect((await get(`/api/answer-activities/${exitTicketSessionId}/summary`, tokens.studentA)).status).toBe(403);
  });

  it('reveal 裁剪：none / score / answer_index 三态，教师始终看全量', async () => {
    const activityId = activityIdOf('whiteboard_quiz', ids.elementB);
    const reveal = (value: string) =>
      db.prepare('UPDATE answer_activities SET reveal_policy_json = ? WHERE id = ?').run(value, activityId);

    reveal('{}');
    let detail = (await (await get(`/api/answer-sessions/${quizSessionId}`, tokens.studentB)).json()) as any;
    expect(detail.session.score).toBeNull();
    expect(detail.responses[0].isCorrect).toBeNull();
    expect(detail.responses[0].score).toBeNull();

    reveal('{"afterSubmit":"score"}');
    detail = (await (await get(`/api/answer-sessions/${quizSessionId}`, tokens.studentB)).json()) as any;
    expect(detail.session.score).toBe(100);
    expect(detail.responses[0].score).toBe(100);
    expect(detail.responses[0].isCorrect).toBeNull();

    reveal('{"afterSubmit":"answer_index","analysis":true}');
    detail = (await (await get(`/api/answer-sessions/${quizSessionId}`, tokens.studentB)).json()) as any;
    expect(detail.responses[0].isCorrect).toBe(true);

    // 教师不受 reveal 影响
    reveal('{}');
    const teacherView = (await (await get(`/api/answer-sessions/${quizSessionId}`, tokens.teacherA)).json()) as any;
    expect(teacherView.session.score).toBe(100);
    expect(teacherView.responses[0].isCorrect).toBe(true);
  });

  it('read=legacy 时统一读面整组 404（可回滚），events=legacy 时不再写事件', async () => {
    setChannelPolicy({ mode: 'shadow', read: 'legacy', events: 'legacy' });
    expect((await get(`/api/answer-activities/${exitTicketSessionId}/summary`, tokens.teacherA)).status).toBe(404);
    expect((await get(`/api/answer-activities/by-source/exit_ticket/${ids.sessionA}`, tokens.teacherA)).status).toBe(
      404,
    );

    const before = (db.prepare('SELECT COUNT(*) AS n FROM answer_events').get() as { n: number }).n;
    expect(
      (
        await post(`/api/classroom/sessions/${ids.lessonA}/exit-ticket`, tokens.studentB, {
          rating: 4,
          coreAnswer: 'A',
          isCorrect: true,
        })
      ).status,
    ).toBe(200);
    const after = (db.prepare('SELECT COUNT(*) AS n FROM answer_events').get() as { n: number }).n;
    expect(after).toBe(before);

    // 恢复
    setChannelPolicy({
      mode: 'shadow',
      read: 'unified',
      events: 'dual',
      sources: {
        poll: { write: 'shadow' },
        exit_ticket: { write: 'shadow' },
        whiteboard_quiz: { write: 'shadow' },
      },
    });
  });
});

describe('阶段 3 · reconcile --apply 补数与收敛', () => {
  beforeEach(() => {
    // 清理上一次补数留下的活动，保证从「只有旧表」开始
    for (const sourceId of [ids.pollB, ids.pollC, ids.elementB, ids.sessionB]) {
      const rows = db.prepare('SELECT id FROM answer_activities WHERE source_id = ?').all(sourceId) as { id: string }[];
      for (const row of rows) {
        db.prepare(
          'DELETE FROM answer_responses WHERE session_id IN (SELECT id FROM answer_sessions WHERE activity_id = ?)',
        ).run(row.id);
        db.prepare('DELETE FROM answer_events WHERE activity_id = ?').run(row.id);
        db.prepare('DELETE FROM answer_sessions WHERE activity_id = ?').run(row.id);
        db.prepare('DELETE FROM answer_items WHERE activity_id = ?').run(row.id);
        db.prepare('DELETE FROM answer_activities WHERE id = ?').run(row.id);
      }
    }
    db.prepare('DELETE FROM classroom_poll_votes WHERE poll_id IN (?, ?)').run(ids.pollB, ids.pollC);
    db.prepare('DELETE FROM classroom_quick_polls WHERE id IN (?, ?)').run(ids.pollB, ids.pollC);
    db.prepare('DELETE FROM classroom_exit_tickets WHERE session_id = ?').run(ids.sessionB);
    db.prepare('DELETE FROM lesson_quiz_submissions WHERE element_id = ?').run(ids.elementB);
  });

  it('历史投票 / 通票 / 随堂测补写后对账 0 差异', async () => {
    db.prepare(
      `INSERT INTO classroom_quick_polls (id, session_id, lesson_id, question_type, title, options_json, correct_option, status, created_at)
       VALUES (?, ?, ?, 'ABCD', '历史投票', '["A","B"]', 'A', 'CLOSED', ?)`,
    ).run(ids.pollB, ids.sessionB, ids.lessonB, NOW);
    db.prepare(
      `INSERT INTO classroom_poll_votes (id, poll_id, student_id, student_name, selected_option, voted_at)
       VALUES ('pv-b1', ?, ?, '甲', 'A', ?), ('pv-b2', ?, ?, '乙', 'B', ?)`,
    ).run(ids.pollB, ids.studentA, NOW, ids.pollB, ids.studentB, NOW);

    db.prepare(
      `INSERT INTO classroom_exit_tickets
         (id, session_id, lesson_id, student_id, student_name, rating, puzzled_concept, feedback,
          core_answer, is_correct, tier_level, challenge_answer, created_at)
       VALUES ('et-b1', ?, ?, ?, '甲', 4, '分数', 'ok', 'B', 1, 'passed', 'C', ?)`,
    ).run(ids.sessionB, ids.lessonB, ids.studentA, NOW);

    db.prepare(
      `INSERT INTO lesson_quiz_submissions (id, lesson_id, element_id, student_id, student_name, answer, score, is_correct, submitted_at)
       VALUES ('lq-b1', ?, ?, ?, '乙', '1', 100, 1, ?)`,
    ).run(ids.lessonB, ids.elementB, ids.studentB, NOW);

    for (const [source, sourceId] of [
      ['poll', ids.pollB],
      ['exit_ticket', ids.sessionB],
      ['whiteboard_quiz', ids.elementB],
    ] as const) {
      const res = await post('/api/admin/answer-channel/reconcile', tokens.admin, { source, sourceId, apply: true });
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.applied).toBe(true);
      expect(body.backfill.sessions).toBeGreaterThan(0);
      expect(body.report.differences).toEqual([]);
      expect(body.report.matched).toBe(body.report.legacyCount);
    }

    // 幂等：再跑一次仍 0 差异且不新增会话
    const before = (db.prepare('SELECT COUNT(*) AS n FROM answer_sessions').get() as { n: number }).n;
    await post('/api/admin/answer-channel/reconcile', tokens.admin, {
      source: 'poll',
      sourceId: ids.pollB,
      apply: true,
    });
    const after = (db.prepare('SELECT COUNT(*) AS n FROM answer_sessions').get() as { n: number }).n;
    expect(after).toBe(before);
  });

  it('空 student_id 历史行跳过并记 missing_student_id，不伪造匿名键', async () => {
    db.prepare(
      `INSERT INTO classroom_quick_polls (id, session_id, lesson_id, question_type, title, options_json, correct_option, status, created_at)
       VALUES (?, ?, ?, 'ABCD', '匿名历史投票', '["A","B"]', 'A', 'CLOSED', ?)`,
    ).run(ids.pollC, ids.sessionB, ids.lessonB, NOW);
    db.prepare(
      `INSERT INTO classroom_poll_votes (id, poll_id, student_id, student_name, selected_option, voted_at)
       VALUES ('pv-c1', ?, ?, '甲', 'A', ?), ('pv-c2', ?, '', '匿名', 'B', ?)`,
    ).run(ids.pollC, ids.studentA, NOW, ids.pollC, NOW);

    const res = await post('/api/admin/answer-channel/reconcile', tokens.admin, {
      source: 'poll',
      sourceId: ids.pollC,
      apply: true,
    });
    const body = (await res.json()) as any;
    expect(body.backfill.skipped).toEqual(
      expect.arrayContaining([expect.objectContaining({ sourceId: ids.pollC, reason: 'missing_student_id' })]),
    );

    const activityId = activityIdOf('poll', ids.pollC);
    const sessions = db
      .prepare('SELECT student_id, anon_key FROM answer_sessions WHERE activity_id = ?')
      .all(activityId) as { student_id: string | null; anon_key: string | null }[];
    expect(sessions).toEqual([{ student_id: ids.studentA, anon_key: null }]);

    // 空 student_id 的旧行无法收敛：如实报 1 条 missing_in_unified
    const report = await reconcile('poll', ids.pollC);
    expect(report.differences).toHaveLength(1);
    expect(report.differences[0]).toMatchObject({ kind: 'missing_in_unified' });
  });

  it('指标：对账差异计入 answer_shadow_diff_total，health 端点可读', async () => {
    resetAnswerChannelMetricsForTests();

    // 造一条「旧表有、新表没有」的投票（无绑定 → activity_missing），再触发一次真实提交事件
    const pollId = 'poll-ans3-metrics';
    db.prepare(
      `INSERT INTO classroom_quick_polls (id, session_id, lesson_id, question_type, title, options_json, correct_option, status, created_at)
       VALUES (?, ?, ?, 'ABCD', '指标投票', '["A","B"]', 'A', 'ACTIVE', ?)`,
    ).run(pollId, ids.sessionB, ids.lessonB, NOW);
    db.prepare(
      `INSERT INTO classroom_poll_votes (id, poll_id, student_id, student_name, selected_option, voted_at)
       VALUES ('pv-m1', ?, ?, '甲', 'A', ?)`,
    ).run(pollId, ids.studentA, NOW);

    expect(
      (
        await post(`/api/classroom/sessions/${ids.lessonA}/exit-ticket`, tokens.studentB, {
          rating: 4,
          coreAnswer: 'A',
          isCorrect: true,
        })
      ).status,
    ).toBe(200);
    const report = await reconcile('poll', pollId);
    expect(report.differences).toHaveLength(1);
    expect(report.differences[0]).toMatchObject({ kind: 'activity_missing' });

    const res = await get('/api/admin/answer-channel/health', tokens.admin);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.policy).toMatchObject({ read: 'unified', events: 'dual' });
    expect(body.metrics.shadowDiffTotal['poll|activity_missing']).toBeGreaterThanOrEqual(1);
    expect(body.metrics.eventPublishTotal['answer.submitted']).toBeGreaterThanOrEqual(1);

    // 非管理员拒绝
    expect((await get('/api/admin/answer-channel/health', tokens.teacherA)).status).toBe(403);

    db.prepare('DELETE FROM classroom_poll_votes WHERE poll_id = ?').run(pollId);
    db.prepare('DELETE FROM classroom_quick_polls WHERE id = ?').run(pollId);
  });
});
