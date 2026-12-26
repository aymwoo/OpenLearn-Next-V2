/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 统一答题通道 · 只读路由（阶段 1）。
 *
 * 重点：路由存在但没有数据时只返回 404；学生只能读自己的会话；
 * 任何响应里都不出现 `answer_key_json` / `anon_key`。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerAnswerRoutes } from '../routes/answers.js';
import { ensureTestSchema } from './helpers/test-schema.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import {
  ensureAnswerActivityBinding,
  appendAnswerEvent,
  startAnswerSession,
} from '../services/answer/answer-service.js';

const NOW = Date.now();
const ids = {
  classA: 'cls-ans-rt-a',
  classB: 'cls-ans-rt-b',
  lessonA: 'les-ans-rt-a',
  sessionA: 'sess-ans-rt-a',
  studentA: 'stu-ans-rt-a',
  studentB: 'stu-ans-rt-b',
  teacherA: 'usr-ans-rt-ta',
  teacherB: 'usr-ans-rt-tb',
  admin: 'usr-ans-rt-admin',
  activity: 'aa_ans_rt_activity',
  answerSession: '',
};

const tokens = {
  studentA: 'tok-ans-rt-sa',
  studentB: 'tok-ans-rt-sb',
  teacherA: 'tok-ans-rt-ta',
  teacherB: 'tok-ans-rt-tb',
  admin: 'tok-ans-rt-admin',
};

let server: Server;
let baseUrl: string;

const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });
const get = (path: string, token?: string) =>
  fetch(`${baseUrl}${path}`, { headers: token ? cookie(token) : undefined });

beforeAll(async () => {
  ensureTestSchema();
  const db = kernelContainer.db;
  const exp = NOW + 3600_000;

  const insertClient = db.prepare(
    'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
  );
  insertClient.run(tokens.teacherA, JSON.stringify({ userId: ids.teacherA, role: 'teacher' }), NOW, exp);
  insertClient.run(tokens.teacherB, JSON.stringify({ userId: ids.teacherB, role: 'teacher' }), NOW, exp);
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

  const insertClass = db.prepare(
    'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?,?,?,?,?,?)',
  );
  insertClass.run(ids.classA, '答题路由甲班', '', 'pa', ids.teacherA, NOW);
  insertClass.run(ids.classB, '答题路由乙班', '', 'pb', ids.teacherB, NOW);

  const insertStudent = db.prepare('INSERT OR REPLACE INTO students (id, name, created_at) VALUES (?,?,?)');
  insertStudent.run(ids.studentA, '路由学生甲', NOW);
  insertStudent.run(ids.studentB, '路由学生乙', NOW);

  const insertEnroll = db.prepare(
    'INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?,?,?)',
  );
  insertEnroll.run(ids.classA, ids.studentA, NOW);
  insertEnroll.run(ids.classB, ids.studentB, NOW);

  db.prepare(
    'INSERT OR REPLACE INTO lessons (id, title, content, timeline, progress_mode, progress_conditions, creator_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(ids.lessonA, '答题路由课节', null, null, 'manual', null, ids.teacherA, NOW, NOW);
  db.prepare(
    'INSERT OR REPLACE INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, started_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(ids.sessionA, ids.lessonA, ids.classA, ids.teacherA, 'IN_CLASS_TEACHING', '4321', NOW, NOW);

  const binding = ensureAnswerActivityBinding(db, {
    sourceType: 'poll',
    sourceId: 'poll-ans-rt',
    title: '路由投票',
    lessonId: ids.lessonA,
    classId: ids.classA,
    classroomSessionId: ids.sessionA,
    createdBy: ids.teacherA,
    now: NOW,
  });
  if (!binding.ok) throw new Error('activity seed failed');

  // 强制使用固定 id，方便断言与清理
  db.prepare('UPDATE answer_activities SET id = ? WHERE id = ?').run(ids.activity, binding.value.id);
  db.prepare(
    `INSERT OR REPLACE INTO answer_items (id, activity_id, item_key, ordinal, type, payload_json, answer_key_json, max_score, created_at)
     VALUES ('ai_ans_rt_1', ?, 'A', 0, 'choice', '{"label":"选项A"}', '{"correct":"A"}', 1, ?)`,
  ).run(ids.activity, NOW);

  const started = startAnswerSession(db, { activityId: ids.activity, studentId: ids.studentA, now: NOW });
  if (!started.ok) throw new Error('session seed failed');
  ids.answerSession = started.value.session.id;
  appendAnswerEvent(db, {
    activityId: ids.activity,
    sessionId: ids.answerSession,
    type: 'progress',
    payload: { revision: 1 },
  });
  appendAnswerEvent(db, {
    activityId: ids.activity,
    sessionId: ids.answerSession,
    type: 'submit',
    payload: { revision: 2 },
  });

  const app = express();
  app.use(express.json());
  registerAnswerRoutes({ app } as any);

  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  const db = kernelContainer.db;
  db.prepare('DELETE FROM answer_events WHERE activity_id = ?').run(ids.activity);
  db.prepare('DELETE FROM answer_sessions WHERE activity_id = ?').run(ids.activity);
  db.prepare('DELETE FROM answer_items WHERE activity_id = ?').run(ids.activity);
  db.prepare('DELETE FROM answer_activities WHERE id = ?').run(ids.activity);
  db.prepare('DELETE FROM classroom_sessions WHERE id = ?').run(ids.sessionA);
  db.prepare('DELETE FROM lessons WHERE id = ?').run(ids.lessonA);
  db.prepare('DELETE FROM class_students WHERE class_id IN (?, ?)').run(ids.classA, ids.classB);
  db.prepare('DELETE FROM students WHERE id IN (?, ?)').run(ids.studentA, ids.studentB);
  db.prepare('DELETE FROM classes WHERE id IN (?, ?)').run(ids.classA, ids.classB);
  db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?, ?, ?)').run(
    tokens.teacherA,
    tokens.teacherB,
    tokens.admin,
    tokens.studentA,
    tokens.studentB,
  );
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('answer routes · 鉴权与字段裁剪', () => {
  it('未登录 401', async () => {
    expect((await get(`/api/answer-activities/${ids.activity}`)).status).toBe(401);
    expect((await get(`/api/answer-sessions/${ids.answerSession}`)).status).toBe(401);
  });

  it('未知活动 / 非 native 会话 id → 404 ANSWER_NOT_FOUND', async () => {
    const missing = await get('/api/answer-activities/aa_missing', tokens.teacherA);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ success: false, code: 'ANSWER_NOT_FOUND' });

    const projected = await get('/api/answer-sessions/proj:assessment:att_1', tokens.teacherA);
    expect(projected.status).toBe(404);
    expect((await projected.json()).code).toBe('ANSWER_NOT_FOUND');
  });

  it('学生读自己班的活动：200，且响应不含答案键 / 创建人', async () => {
    const res = await get(`/api/answer-activities/${ids.activity}`, tokens.studentA);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.success).toBe(true);
    expect(body.activity.id).toBe(ids.activity);
    expect(body.activity.createdBy).toBeNull();
    expect(JSON.stringify(body)).not.toContain('answerKey');
    expect(JSON.stringify(body)).not.toContain('correct');
  });

  it('外班学生读活动 / 读会话均 403', async () => {
    expect((await get(`/api/answer-activities/${ids.activity}`, tokens.studentB)).status).toBe(403);
    expect((await get(`/api/answer-sessions/${ids.answerSession}`, tokens.studentB)).status).toBe(403);
  });

  it('会话详情：本人 200 且带题目（无答案键），本班教师 200', async () => {
    const own = await get(`/api/answer-sessions/${ids.answerSession}`, tokens.studentA);
    expect(own.status).toBe(200);
    const body: any = await own.json();
    expect(body.session.id).toBe(ids.answerSession);
    expect(body.items).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain('correct');
    expect(JSON.stringify(body)).not.toContain('anon_key');

    expect((await get(`/api/answer-sessions/${ids.answerSession}`, tokens.teacherA)).status).toBe(200);
    expect((await get(`/api/answer-sessions/${ids.answerSession}`, tokens.teacherB)).status).toBe(403);
    expect((await get(`/api/answer-activities/${ids.activity}`, tokens.admin)).status).toBe(200);
  });

  it('事件流水：按 session 过滤，支持 afterSeq 增量', async () => {
    const all = await get(`/api/answer-sessions/${ids.answerSession}/events`, tokens.studentA);
    expect(all.status).toBe(200);
    const allBody: any = await all.json();
    expect(allBody.events.map((event: any) => event.type)).toEqual(['progress', 'submit']);

    const incremental = await get(`/api/answer-sessions/${ids.answerSession}/events?afterSeq=1`, tokens.studentA);
    const incrementalBody: any = await incremental.json();
    expect(incrementalBody.events.map((event: any) => event.type)).toEqual(['submit']);

    expect((await get(`/api/answer-sessions/${ids.answerSession}/events`, tokens.studentB)).status).toBe(403);
  });
});
