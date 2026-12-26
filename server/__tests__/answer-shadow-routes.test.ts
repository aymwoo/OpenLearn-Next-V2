/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 统一答题通道 · 阶段 2 影子双写（路由级回归）。
 *
 * 验证「开关关 / 开关开」两条路径的端到端行为：
 * - 关闭时：旧接口响应与落库与现状完全一致，`answer_*` 一行不写；
 * - 打开时：投票、通票、白板随堂测三条通道都在旧写之后镜像，且可被
 *   `GET /api/admin/answer-channel/reconcile` 逐条对账为零差异；
 * - 对账端点只对管理员开放，非法 source 返回 400。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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

const NOW = Date.now();

const ids = {
  classA: 'cls-ans2-a',
  lessonA: 'les-ans2-a',
  sessionA: 'cs-ans2-a',
  elementA: 'el-ans2-a',
  poll: 'poll-ans2-1',
  teacherA: 'usr-ans2-ta',
  admin: 'usr-ans2-admin',
  studentA: 'stu-ans2-a',
  studentB: 'stu-ans2-b',
};

const tokens = {
  teacherA: 'tok-ans2-ta',
  admin: 'tok-ans2-admin',
  studentA: 'tok-ans2-sa',
  studentB: 'tok-ans2-sb',
};

let server: Server;
let baseUrl: string;

const db = kernelContainer.db;

const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });
const jsonHeaders = (token: string) => ({ 'Content-Type': 'application/json', ...cookie(token) });
const post = (urlPath: string, token: string, body?: Record<string, unknown>) =>
  fetch(`${baseUrl}${urlPath}`, { method: 'POST', headers: jsonHeaders(token), body: JSON.stringify(body ?? {}) });
const get = (urlPath: string, token: string) => fetch(`${baseUrl}${urlPath}`, { headers: cookie(token) });

function countAnswerRows(sourceType?: string): number {
  const row = sourceType
    ? (db.prepare('SELECT COUNT(*) AS n FROM answer_activities WHERE source_type = ?').get(sourceType) as { n: number })
    : (db.prepare('SELECT COUNT(*) AS n FROM answer_activities').get() as { n: number });
  return row.n;
}

function seedPoll(): void {
  db.prepare('DELETE FROM classroom_poll_votes WHERE poll_id = ?').run(ids.poll);
  db.prepare('DELETE FROM classroom_quick_polls WHERE id = ?').run(ids.poll);
  db.prepare(
    `INSERT INTO classroom_quick_polls
       (id, session_id, lesson_id, question_type, title, options_json, correct_option, status, created_at)
     VALUES (?, ?, ?, 'ABCD', '路由镜像投票', '["A","B"]', 'A', 'ACTIVE', ?)`,
  ).run(ids.poll, ids.sessionA, ids.lessonA, NOW);
}

function clearLegacyRows(): void {
  db.prepare('DELETE FROM classroom_poll_votes WHERE poll_id = ?').run(ids.poll);
  db.prepare('DELETE FROM classroom_quick_polls WHERE id = ?').run(ids.poll);
  db.prepare('DELETE FROM classroom_exit_tickets WHERE session_id = ?').run(ids.sessionA);
  db.prepare('DELETE FROM lesson_quiz_submissions WHERE lesson_id = ?').run(ids.lessonA);
}

beforeAll(async () => {
  ensureTestSchema();

  const app = express();
  app.use(express.json());
  const ctx = {
    app,
    // 路由内部只用 `io.to(rooms).emit(...)`；给一个最小桩即可，不启动真实 Socket.IO。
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
  insertUser.run(ids.teacherA, 'ans2_ta', 'x', 'teacher', '镜像教师', NOW);
  insertUser.run(ids.admin, 'ans2_admin', 'x', 'administrator', '镜像管理员', NOW);
  insertUser.run(ids.studentA, 'ans2_sa', 'x', 'student', '镜像学生甲', NOW);
  insertUser.run(ids.studentB, 'ans2_sb', 'x', 'student', '镜像学生乙', NOW);

  db.prepare('INSERT OR REPLACE INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
    ids.classA,
    '镜像班',
    ids.teacherA,
    NOW,
  );
  const insertStudent = db.prepare(
    'INSERT OR REPLACE INTO students (id, name, student_number, created_at) VALUES (?, ?, ?, ?)',
  );
  insertStudent.run(ids.studentA, '镜像学生甲', 'ans2-sa', NOW);
  insertStudent.run(ids.studentB, '镜像学生乙', 'ans2-sb', NOW);
  const enroll = db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)');
  enroll.run(ids.classA, ids.studentA, NOW);
  enroll.run(ids.classA, ids.studentB, NOW);

  db.prepare(
    'INSERT OR REPLACE INTO lessons (id, title, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(ids.lessonA, '镜像课节', ids.teacherA, NOW, NOW);
  db.prepare(
    `INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, started_at)
     VALUES (?, ?, ?, ?, 'IN_CLASS_TEACHING', '4321', ?, ?)
     ON CONFLICT(id) DO UPDATE SET stage = excluded.stage`,
  ).run(ids.sessionA, ids.lessonA, ids.classA, ids.teacherA, NOW, NOW);

  db.prepare('DELETE FROM whiteboard_elements WHERE id = ?').run(ids.elementA);
  db.prepare(`INSERT INTO whiteboard_elements (id, lesson_id, type, data, created_at) VALUES (?, ?, 'quiz', ?, ?)`).run(
    ids.elementA,
    ids.lessonA,
    JSON.stringify({ question: '路由随堂测', options: ['A', 'B'], correctIndex: 1 }),
    NOW,
  );

  seedPoll();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));

  const activities = db.prepare('SELECT id FROM answer_activities WHERE lesson_id = ?').all(ids.lessonA) as {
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

  clearLegacyRows();
  db.prepare('DELETE FROM whiteboard_elements WHERE id = ?').run(ids.elementA);
  db.prepare('DELETE FROM classroom_sessions WHERE id = ?').run(ids.sessionA);
  db.prepare('DELETE FROM lessons WHERE id = ?').run(ids.lessonA);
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

  // 复位开关，避免影响同 worker 的其它测试
  setRuntimePolicies(db, { answerChannel: null });
});

describe('阶段 2 影子双写 · 开关关闭', () => {
  it('投票：响应与现状一致，answer_* 不写', async () => {
    const res = await post(`/api/classroom/sessions/${ids.lessonA}/quick-poll/${ids.poll}/vote`, tokens.studentA, {
      option: 'A',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, distribution: { A: 1 }, totalVotes: 1 });
    expect(countAnswerRows('poll')).toBe(0);

    const oldVote = db
      .prepare('SELECT selected_option FROM classroom_poll_votes WHERE poll_id = ? AND student_id = ?')
      .get(ids.poll, ids.studentA) as { selected_option: string };
    expect(oldVote.selected_option).toBe('A');
  });

  it('结课通票：旧表落库，answer_* 不写', async () => {
    const res = await post(`/api/classroom/sessions/${ids.lessonA}/exit-ticket`, tokens.studentA, {
      rating: 5,
      coreAnswer: 'B',
      isCorrect: true,
      tierLevel: 'passed',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, totalSubmitted: 1 });
    expect(countAnswerRows('exit_ticket')).toBe(0);
  });

  it('白板随堂测：旧表落库，answer_* 不写', async () => {
    const res = await post(`/api/lessons/${ids.lessonA}/quiz-submit`, tokens.studentA, {
      elementId: ids.elementA,
      answer: 1,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success?: boolean; score?: number; isCorrect?: boolean };
    expect(body).toMatchObject({ success: true, score: 100, isCorrect: true });
    expect(countAnswerRows('whiteboard_quiz')).toBe(0);
  });

  it('关闭状态下对账端点仍可用（差异报告如实反映未镜像）', async () => {
    const res = await get('/api/admin/answer-channel/reconcile?source=poll', tokens.admin);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);
    expect(body.report.legacyCount).toBe(1);
    expect(body.report.differences[0]).toMatchObject({ kind: 'activity_missing' });
  });
});

describe('阶段 2 影子双写 · 开关打开（shadow）', () => {
  beforeAll(() => {
    // 清掉关闭阶段留下的旧行，让打开阶段的「旧表 == 新表」可直接对账
    clearLegacyRows();
    seedPoll();
    setRuntimePolicies(db, {
      answerChannel: {
        mode: 'shadow',
        sources: {
          poll: { write: 'shadow' },
          exit_ticket: { write: 'shadow' },
          whiteboard_quiz: { write: 'shadow' },
        },
      },
    });
  });

  it('投票：两名学生各镜像一条会话与一条响应，旧响应不变', async () => {
    const first = await post(`/api/classroom/sessions/${ids.lessonA}/quick-poll/${ids.poll}/vote`, tokens.studentA, {
      option: 'A',
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ success: true, distribution: { A: 1 }, totalVotes: 1 });

    const second = await post(`/api/classroom/sessions/${ids.lessonA}/quick-poll/${ids.poll}/vote`, tokens.studentB, {
      option: 'B',
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ success: true, distribution: { A: 1, B: 1 }, totalVotes: 2 });

    expect(countAnswerRows('poll')).toBe(1);
    const sessions = db
      .prepare(
        "SELECT COUNT(*) AS n FROM answer_sessions WHERE activity_id IN (SELECT id FROM answer_activities WHERE source_type = 'poll')",
      )
      .get() as { n: number };
    expect(sessions.n).toBe(2);
  });

  it('结课通票：两名学生各镜像 core/challenge 两条响应', async () => {
    for (const token of [tokens.studentA, tokens.studentB]) {
      const res = await post(`/api/classroom/sessions/${ids.lessonA}/exit-ticket`, token, {
        rating: 4,
        coreAnswer: 'B',
        isCorrect: true,
        tierLevel: 'passed',
      });
      expect(res.status).toBe(200);
    }
    const responses = db
      .prepare(
        `SELECT COUNT(*) AS n FROM answer_responses
          WHERE session_id IN (
            SELECT id FROM answer_sessions
             WHERE activity_id IN (SELECT id FROM answer_activities WHERE source_type = 'exit_ticket'))`,
      )
      .get() as { n: number };
    expect(responses.n).toBe(4); // 2 名学生 × (core + challenge)
  });

  it('白板随堂测：镜像分数与答案，payload 不含答案键', async () => {
    for (const token of [tokens.studentA, tokens.studentB]) {
      const res = await post(`/api/lessons/${ids.lessonA}/quiz-submit`, token, {
        elementId: ids.elementA,
        answer: 1,
      });
      expect(res.status).toBe(200);
    }
    const item = db
      .prepare(
        `SELECT payload_json, answer_key_json FROM answer_items
          WHERE activity_id IN (SELECT id FROM answer_activities WHERE source_type = 'whiteboard_quiz')`,
      )
      .get() as { payload_json: string; answer_key_json: string };
    expect(item.payload_json).not.toContain('correctIndex');
    expect(JSON.parse(item.answer_key_json)).toMatchObject({ correctIndex: 1 });
  });

  it('对账：三条通道逐条一致，差异为 0', async () => {
    const poll = (await (
      await get(`/api/admin/answer-channel/reconcile?source=poll&sourceId=${ids.poll}`, tokens.admin)
    ).json()) as any;
    expect(poll.report).toMatchObject({ legacyCount: 2, matched: 2, differences: [] });

    const exitTicket = (await (
      await get(`/api/admin/answer-channel/reconcile?source=exit_ticket&sourceId=${ids.sessionA}`, tokens.admin)
    ).json()) as any;
    expect(exitTicket.report).toMatchObject({ legacyCount: 2, matched: 2, differences: [] });

    const quiz = (await (
      await get(`/api/admin/answer-channel/reconcile?source=whiteboard_quiz&sourceId=${ids.elementA}`, tokens.admin)
    ).json()) as any;
    expect(quiz.report).toMatchObject({ legacyCount: 2, matched: 2, differences: [] });
  });
});

describe('阶段 2 对账端点 · 鉴权与参数', () => {
  it('学生 403，非法 source 400', async () => {
    expect((await get('/api/admin/answer-channel/reconcile?source=poll', tokens.studentA)).status).toBe(403);
    expect((await get('/api/admin/answer-channel/reconcile?source=buzzer', tokens.admin)).status).toBe(400);
  });
});
