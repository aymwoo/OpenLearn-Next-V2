/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 大屏展台数据接口 · 身份收窄与课节隔离（优化计划阶段 0）
 *
 * 两件必须锁死的事：
 * 1. `/api/classroom/stage/:lessonId/data` 只服务教师端（展台 / 驾驶舱 / 课堂简报）；
 *    响应里含入课口令（`checkinCode`）与课堂动态（`feed`，带他人姓名），学生身份必须 403；
 * 2. `courseware` 统计必须按课节过滤 —— 此前是全库聚合，别节课的提交会串进本节大屏。
 *    课节归属两个来源：`courseware_attempt.lesson_id`（迁移 098）与
 *    `learning_surface_attempts.courseware_attempt_id`（迁移 085）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerClassroomRoutes } from '../routes/classroom.js';
import { ClassroomRuntimeService } from '../services/classroom-runtime-service.js';
import { invalidateClassroomReadCache } from '../utils/ttl-cache.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { ensureTestSchema } from './helpers/test-schema.js';
import type { Server as SocketIOServer } from 'socket.io';

const teacherA = 'usr-stage0-ta';
const teacherB = 'usr-stage0-tb';
const admin = 'usr-stage0-admin';
const studentA1 = 'stu-stage0-a1';
const studentA2 = 'stu-stage0-a2';
const studentB1 = 'stu-stage0-b1';

const classA = 'cls-stage0-a';
const classB = 'cls-stage0-b';
const lessonA = 'les-stage0-a';
const lessonB = 'les-stage0-b';
const sessionA = 'sess-stage0-a';
const sessionB = 'sess-stage0-b';

const cwA = 'cw-stage0-a';
const cwB = 'cw-stage0-b';
const attA1 = 'att-stage0-a1'; // lesson_id 直连课节 A
const attA2 = 'att-stage0-a2'; // lesson_id 为空，靠 Surface 关联兜底到课节 A
const attB1 = 'att-stage0-b1'; // 课节 B

const surfaceA = 'sf-stage0-a';
const surfaceAttemptA = 'lsa-stage0-a';

const tokens = {
  teacherA: 'tok-stage0-ta',
  teacherB: 'tok-stage0-tb',
  admin: 'tok-stage0-admin',
  studentA1: 'tok-stage0-sa1',
  studentB1: 'tok-stage0-sb1',
};

let server: Server;
let baseUrl: string;

const cookieOf = (token: string) => ({ Cookie: `edu_os_token=${token}` });
const getStage = (lessonId: string, token: string) =>
  fetch(`${baseUrl}/api/classroom/stage/${lessonId}/data`, { headers: cookieOf(token) });

beforeAll(async () => {
  ensureTestSchema();
  const db = kernelContainer.db;
  const now = Date.now();
  const exp = now + 3600_000;

  const insertSession = db.prepare(
    'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
  );
  insertSession.run(
    tokens.teacherA,
    JSON.stringify({ userId: teacherA, role: 'teacher', username: 'stage0_ta' }),
    now,
    exp,
  );
  insertSession.run(
    tokens.teacherB,
    JSON.stringify({ userId: teacherB, role: 'teacher', username: 'stage0_tb' }),
    now,
    exp,
  );
  insertSession.run(
    tokens.admin,
    JSON.stringify({ userId: admin, role: 'administrator', username: 'stage0_admin' }),
    now,
    exp,
  );
  insertSession.run(
    tokens.studentA1,
    JSON.stringify({ userId: studentA1, studentId: studentA1, role: 'student' }),
    now,
    exp,
  );
  insertSession.run(
    tokens.studentB1,
    JSON.stringify({ userId: studentB1, studentId: studentB1, role: 'student' }),
    now,
    exp,
  );

  const insertClass = db.prepare(
    'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertClass.run(classA, '课节隔离甲班', '', 'pass-a', teacherA, now);
  insertClass.run(classB, '课节隔离乙班', '', 'pass-b', teacherB, now);

  const insertStudent = db.prepare(
    'INSERT OR REPLACE INTO students (id, student_number, name, created_at) VALUES (?, ?, ?, ?)',
  );
  insertStudent.run(studentA1, 'STAGE0-A1', '甲班学生一', now);
  insertStudent.run(studentA2, 'STAGE0-A2', '甲班学生二', now);
  insertStudent.run(studentB1, 'STAGE0-B1', '乙班学生一', now);

  const insertEnrollment = db.prepare(
    'INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)',
  );
  insertEnrollment.run(classA, studentA1, now);
  insertEnrollment.run(classA, studentA2, now);
  insertEnrollment.run(classB, studentB1, now);

  const insertLesson = db.prepare(
    'INSERT OR REPLACE INTO lessons (id, title, content, timeline, progress_mode, progress_conditions, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insertLesson.run(lessonA, '课节隔离甲课', null, null, 'manual', null, teacherA, now, now);
  insertLesson.run(lessonB, '课节隔离乙课', null, null, 'manual', null, teacherB, now, now);

  const insertClassroomSession = db.prepare(
    `INSERT OR REPLACE INTO classroom_sessions
       (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertClassroomSession.run(sessionA, lessonA, classA, teacherA, 'IN_CLASS_TEACHING', '4821', now, now);
  insertClassroomSession.run(sessionB, lessonB, classB, teacherB, 'IN_CLASS_TEACHING', '9137', now, now);

  const insertCourseware = db.prepare(
    'INSERT OR REPLACE INTO courseware (id, uuid, name, type, entry, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertCourseware.run(cwA, 'cw-stage0-uuid-a', '甲课课件', 'html', 'index.html', now);
  insertCourseware.run(cwB, 'cw-stage0-uuid-b', '乙课课件', 'html', 'index.html', now);

  const insertAttempt = db.prepare(
    'INSERT OR REPLACE INTO courseware_attempt (id, courseware_id, student_id, started_at, status, lesson_id) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertAttempt.run(attA1, cwA, studentA1, now, 'completed', lessonA);
  insertAttempt.run(attA2, cwA, studentA2, now, 'active', null);
  insertAttempt.run(attB1, cwB, studentB1, now, 'submitted', lessonB);

  const insertResult = db.prepare(
    'INSERT OR REPLACE INTO submission_result (id, attempt_id, score, comment, completion, extra_json) VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertResult.run('sr-stage0-a1', attA1, 100, '', 1.0, '{}');
  insertResult.run('sr-stage0-a2', attA2, 60, '', 0.5, '{}');
  insertResult.run('sr-stage0-b1', attB1, 80, '', 0.25, '{}');

  db.prepare(
    'INSERT OR REPLACE INTO learning_surfaces (id, lesson_id, kind, owner_id, content_ref_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    surfaceA,
    lessonA,
    'courseware',
    teacherA,
    JSON.stringify({ source: { kind: 'courseware', id: 'cw-stage0-uuid-a' } }),
    now,
    now,
  );
  db.prepare(
    `INSERT OR REPLACE INTO learning_surface_attempts
       (id, lesson_id, surface_id, student_id, attempt_no, renderer_id, status, is_preview, courseware_attempt_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(surfaceAttemptA, lessonA, surfaceA, studentA2, 1, 'courseware', 'active', 0, attA2, now, now);

  const app = express();
  app.use(express.json());
  const runtime = new ClassroomRuntimeService(db, {
    emit: () => {},
    to: () => ({ emit: () => {} }),
  } as unknown as SocketIOServer);
  registerClassroomRoutes({ app, io: { emit: () => {}, to: () => ({ emit: () => {} }) } } as any, runtime);

  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  invalidateClassroomReadCache(lessonA);
  invalidateClassroomReadCache(lessonB);
});

afterAll(async () => {
  const db = kernelContainer.db;
  db.prepare('DELETE FROM submission_result WHERE attempt_id IN (?, ?, ?)').run(attA1, attA2, attB1);
  db.prepare('DELETE FROM courseware_attempt WHERE id IN (?, ?, ?)').run(attA1, attA2, attB1);
  db.prepare('DELETE FROM learning_surface_attempts WHERE id = ?').run(surfaceAttemptA);
  db.prepare('DELETE FROM learning_surfaces WHERE id = ?').run(surfaceA);
  db.prepare('DELETE FROM courseware WHERE id IN (?, ?)').run(cwA, cwB);
  db.prepare('DELETE FROM classroom_sessions WHERE id IN (?, ?)').run(sessionA, sessionB);
  db.prepare('DELETE FROM class_students WHERE class_id IN (?, ?)').run(classA, classB);
  db.prepare('DELETE FROM students WHERE id IN (?, ?, ?)').run(studentA1, studentA2, studentB1);
  db.prepare('DELETE FROM lessons WHERE id IN (?, ?)').run(lessonA, lessonB);
  db.prepare('DELETE FROM classes WHERE id IN (?, ?)').run(classA, classB);
  db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?, ?, ?)').run(
    tokens.teacherA,
    tokens.teacherB,
    tokens.admin,
    tokens.studentA1,
    tokens.studentB1,
  );
  invalidateClassroomReadCache(lessonA);
  invalidateClassroomReadCache(lessonB);
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('大屏展台接口 · 身份收窄', () => {
  it('学生请求返回 403，响应体不含 checkinCode / feed', async () => {
    for (const lessonId of [lessonA, lessonB]) {
      const res = await getStage(lessonId, tokens.studentA1);
      expect(res.status).toBe(403);
      const body = (await res.json()) as any;
      expect(body.checkinCode).toBeUndefined();
      expect(body.feed).toBeUndefined();
      expect(body).not.toHaveProperty('attendance');
    }
  });

  it('本班教师 200，且保留入课口令与课堂动态字段', async () => {
    const res = await getStage(lessonA, tokens.teacherA);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.lessonId).toBe(lessonA);
    expect(body.checkinCode).toBe('4821');
    expect(Array.isArray(body.feed)).toBe(true);
  });

  it('管理员 200', async () => {
    expect((await getStage(lessonA, tokens.admin)).status).toBe(200);
  });

  it('外班教师仍被对象级校验拦下（403）', async () => {
    expect((await getStage(lessonA, tokens.teacherB)).status).toBe(403);
    expect((await getStage(lessonB, tokens.teacherA)).status).toBe(403);
  });
});

describe('大屏展台接口 · 课件统计按课节隔离', () => {
  it('只统计当前课节：直连 lesson_id 与 Surface 关联兜底都计入', async () => {
    const res = await getStage(lessonA, tokens.teacherA);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    // attA1（lesson_id 直连）+ attA2（Surface 关联兜底），不含课节 B 的 attB1
    expect(body.courseware.attempts).toBe(2);
    expect(body.courseware.participants).toBe(2);
    expect(body.courseware.completed).toBe(1);
    // (1.0 + 0.5) / 2 = 75%
    expect(body.courseware.avgCompletion).toBe(75);
  });

  it('另一个课节只统计自己的提交（跨课节不串）', async () => {
    const res = await getStage(lessonB, tokens.teacherB);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(body.courseware.attempts).toBe(1);
    expect(body.courseware.participants).toBe(1);
    expect(body.courseware.completed).toBe(1);
    expect(body.courseware.avgCompletion).toBe(25);
  });

  it('未归属任何课节的提交不计入本节（避免别节课成绩混入）', async () => {
    const db = kernelContainer.db;
    const now = Date.now();
    db.prepare(
      'INSERT OR REPLACE INTO courseware_attempt (id, courseware_id, student_id, started_at, status, lesson_id) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('att-stage0-orphan', cwA, studentB1, now, 'completed', null);
    invalidateClassroomReadCache(lessonA);

    try {
      const res = await getStage(lessonA, tokens.teacherA);
      const body = (await res.json()) as any;
      expect(body.courseware.attempts).toBe(2);
    } finally {
      db.prepare('DELETE FROM courseware_attempt WHERE id = ?').run('att-stage0-orphan');
      invalidateClassroomReadCache(lessonA);
    }
  });
});
