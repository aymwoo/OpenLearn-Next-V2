/**
 * IL0ZVP：学生交完结课通票点「完成」后，只解除本人、本课节的课堂锁定。
 *
 * 服务端必须挡住三类越权：未交通票不能解锁、教师不能用学生端点、
 * 学生不能借此解掉别的课节/别人的锁定。full 与 navigation 两种 mode 同口径。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerClassroomRoutes } from '../routes/classroom.js';
import { ClassroomRuntimeService } from '../services/classroom-runtime-service.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { ensureTestSchema } from './helpers/test-schema.js';

describe('结课通票完成后的学生自解锁', () => {
  let server: Server;
  let baseUrl: string;
  const emitted: Array<{ room: string; event: string; payload: Record<string, unknown> }> = [];

  const lessonId = 'les-il0zvp-exit-unlock';
  const otherLessonId = 'les-il0zvp-other';
  const classId = 'cls-il0zvp-exit-unlock';
  const sessionId = 'ses-il0zvp-exit-unlock';
  const studentId = 'stu-il0zvp-exit-unlock';
  const teacherId = 'usr-il0zvp-exit-unlock';
  const studentToken = 'tok-il0zvp-exit-unlock-student';
  const teacherToken = 'tok-il0zvp-exit-unlock-teacher';
  const db = kernelContainer.db;

  const studentCookie = {
    Cookie: `edu_os_token=${studentToken}`,
    'Content-Type': 'application/json',
  };
  const jsonBody = async (res: Response) =>
    (await res.json()) as { success?: boolean; unlocked?: boolean; error?: string };
  const complete = () =>
    fetch(`${baseUrl}/api/classroom/sessions/${lessonId}/exit-ticket/complete`, {
      method: 'POST',
      headers: studentCookie,
      body: '{}',
    });
  const lockRow = () =>
    db.prepare('SELECT locked_lesson_id, lock_mode, lock_target FROM students WHERE id = ?').get(studentId) as {
      locked_lesson_id: string | null;
      lock_mode: string;
      lock_target: string | null;
    };
  const setLock = (mode: 'full' | 'navigation', lesson = lessonId) =>
    db
      .prepare('UPDATE students SET locked_lesson_id = ?, lock_mode = ?, lock_target = ? WHERE id = ?')
      .run(lesson, mode, mode === 'navigation' ? '{"tab":"progress"}' : null, studentId);
  const insertTicket = () =>
    db
      .prepare(
        `INSERT OR REPLACE INTO classroom_exit_tickets (id, session_id, lesson_id, student_id, student_name, rating, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(`ticket-il0zvp`, sessionId, lessonId, studentId, '解锁学生', 5, Date.now());

  beforeAll(async () => {
    ensureTestSchema();
    const io = {
      to: (room: string) => ({
        emit: (event: string, payload: Record<string, unknown>) => emitted.push({ room, event, payload }),
      }),
    };
    const app = express();
    app.use(express.json());
    registerClassroomRoutes(
      { app, io } as unknown as Parameters<typeof registerClassroomRoutes>[0],
      new ClassroomRuntimeService(db),
    );
    await new Promise<void>((resolve) => {
      server = createServer(app).listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const now = Date.now();
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(studentId, 'il0zvp_student', '解锁学生', 'hash', 'student', now);
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(teacherId, 'il0zvp_teacher', '锁定教师', 'hash', 'teacher', now);
    db.prepare('INSERT OR REPLACE INTO students (id, student_number, name, created_at) VALUES (?, ?, ?, ?)').run(
      studentId,
      'IL0ZVP-001',
      '解锁学生',
      now,
    );
    db.prepare('INSERT OR REPLACE INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
      classId,
      'IL0ZVP 班级',
      teacherId,
      now,
    );
    db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      studentId,
      now,
    );
    for (const id of [lessonId, otherLessonId]) {
      db.prepare(
        'INSERT OR REPLACE INTO lessons (id, title, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ).run(id, `IL0ZVP ${id}`, teacherId, now, now);
    }
    db.prepare(
      `INSERT OR REPLACE INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(sessionId, lessonId, classId, teacherId, 'WRAP_UP_EXIT_TICKET', now);
    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    insertSession.run(
      studentToken,
      JSON.stringify({ userId: studentId, studentId, role: 'student', username: 'il0zvp_student' }),
      now,
      now + 86400000,
    );
    insertSession.run(
      teacherToken,
      JSON.stringify({ userId: teacherId, role: 'teacher', username: 'il0zvp_teacher' }),
      now,
      now + 86400000,
    );
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    db.prepare('DELETE FROM classroom_exit_tickets WHERE session_id = ?').run(sessionId);
    db.prepare('DELETE FROM classroom_sessions WHERE id = ?').run(sessionId);
    db.prepare('DELETE FROM class_students WHERE student_id = ?').run(studentId);
    db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
    db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
    db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?)').run(studentToken, teacherToken);
    db.prepare('DELETE FROM lessons WHERE id IN (?, ?)').run(lessonId, otherLessonId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(studentId, teacherId);
  });

  it('full 锁定：通票已落库后解锁本人本课节，并定向广播解锁事件', async () => {
    insertTicket();
    setLock('full');
    const res = await complete();
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ success: true, unlocked: true });
    expect(lockRow()).toMatchObject({ locked_lesson_id: null, lock_mode: 'full', lock_target: null });
    const unlockEvent = emitted.find((e) => e.event === 'class-lock-status-changed');
    expect(unlockEvent).toMatchObject({
      room: `user-${studentId}`,
      payload: { lessonId, classId, locked: false, mode: 'full', target: null },
    });
  });

  it('navigation 锁定同样解除', async () => {
    insertTicket();
    setLock('navigation');
    const res = await complete();
    expect(res.status).toBe(200);
    expect((await jsonBody(res)).unlocked).toBe(true);
    expect(lockRow().locked_lesson_id).toBeNull();
  });

  it('未提交通票不能解锁，锁定保持原样', async () => {
    db.prepare('DELETE FROM classroom_exit_tickets WHERE session_id = ?').run(sessionId);
    setLock('full');
    const res = await complete();
    expect(res.status).toBe(409);
    expect(String((await jsonBody(res)).error)).toContain('尚未提交');
    expect(lockRow().locked_lesson_id).toBe(lessonId);
  });

  it('不能借本课通票解掉另一课节的锁定', async () => {
    insertTicket();
    setLock('navigation', otherLessonId);
    const res = await complete();
    expect(res.status).toBe(200);
    expect((await jsonBody(res)).unlocked).toBe(false);
    expect(lockRow()).toMatchObject({ locked_lesson_id: otherLessonId, lock_mode: 'navigation' });
  });

  it('教师身份不能调用学生自解锁端点', async () => {
    insertTicket();
    setLock('full');
    const res = await fetch(`${baseUrl}/api/classroom/sessions/${lessonId}/exit-ticket/complete`, {
      method: 'POST',
      headers: { Cookie: `edu_os_token=${teacherToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(403);
    expect(lockRow().locked_lesson_id).toBe(lessonId);
  });
});
