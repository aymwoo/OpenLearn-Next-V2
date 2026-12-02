import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerCoursewareRoutes } from '../routes/courseware.js';
import type { ServerContext } from '../context.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import {
  cleanupCoursewareBridgeEvents,
  recordCoursewareBridgeEvent,
  sanitizeBridgeEventDetail,
} from '../services/courseware-bridge-events.js';

/**
 * 迁移 084：诊断事件上报。
 * 核心约束：白名单事件名、服务端补学生/班级、detail 只留白名单键（不落作答内容）。
 */
describe('courseware bridge events ingest', () => {
  let server: Server;
  let baseUrl: string;
  const db = kernelContainer.db;
  const now = Date.now();

  const studentId = 'stu-cbe-0001';
  const studentToken = 'tok-cbe-0001';
  const classId = 'cls-cbe-0001';
  const lessonId = 'lesson-cbe-0001';
  const coursewareId = 'cw-cbe-0001';
  const ownAttemptId = 'att-cbe-own-0001';
  const otherAttemptId = 'att-cbe-other-0001';
  const cookie = { Cookie: `edu_os_token=${studentToken}` };

  const postEvent = (body: unknown, headers: Record<string, string> = cookie) =>
    fetch(`${baseUrl}/api/courseware/bridge-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(studentId, 'cbe_student', 'placeholder', 'student', '诊断学生', now);
    db.prepare(
      'INSERT OR REPLACE INTO students (id, student_number, name, email, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(studentId, 'stu-cbe-0001-num', '诊断学生', 'cbe@test', now);
    db.prepare('INSERT OR REPLACE INTO classes (id, name, class_passcode, created_at) VALUES (?, ?, ?, ?)').run(
      classId,
      '诊断班',
      'pass-cbe',
      now,
    );
    db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      studentId,
      now,
    );
    db.prepare(
      'INSERT OR REPLACE INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('cs-cbe-0001', lessonId, classId, 'teacher-cbe', 'IN_CLASS_TEACHING', now);
    db.prepare(
      'INSERT OR REPLACE INTO courseware (id, uuid, name, type, entry, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(coursewareId, coursewareId, '诊断课件', 'html', 'index.html', now);
    const insertAttempt = db.prepare(
      'INSERT OR REPLACE INTO courseware_attempt (id, courseware_id, student_id, started_at, status) VALUES (?, ?, ?, ?, ?)',
    );
    insertAttempt.run(ownAttemptId, coursewareId, studentId, now, 'active');
    insertAttempt.run(otherAttemptId, coursewareId, 'stu-cbe-other', now, 'active');
    db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(
      studentToken,
      JSON.stringify({ userId: studentId, studentId, role: 'student', username: 'cbe_student' }),
      now,
      now + 60 * 60 * 1000,
    );

    const app = express();
    app.use(express.json());
    registerCoursewareRoutes({ app, io: { emit: () => undefined } } as unknown as ServerContext);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.prepare('DELETE FROM courseware_bridge_events WHERE courseware_id = ?').run(coursewareId);
    db.prepare('DELETE FROM courseware_attempt WHERE id IN (?, ?)').run(ownAttemptId, otherAttemptId);
    db.prepare('DELETE FROM courseware WHERE id = ?').run(coursewareId);
    db.prepare('DELETE FROM classroom_sessions WHERE id = ?').run('cs-cbe-0001');
    db.prepare('DELETE FROM class_students WHERE class_id = ?').run(classId);
    db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
    db.prepare('DELETE FROM client_sessions WHERE id = ?').run(studentToken);
    db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
    db.prepare('DELETE FROM users WHERE id = ?').run(studentId);
  });

  it('未登录上报 → 401', async () => {
    const res = await postEvent({ eventType: 'legacy_fallback' }, {});
    expect(res.status).toBe(401);
  });

  it('非白名单事件名 → 400 且不落库', async () => {
    const res = await postEvent({ eventType: 'answer_copied', attempt_id: ownAttemptId });
    expect(res.status).toBe(400);
    const count = db
      .prepare("SELECT COUNT(*) AS c FROM courseware_bridge_events WHERE event_type = 'answer_copied'")
      .get() as { c: number };
    expect(count.c).toBe(0);
  });

  it('学生上报：服务端补学生/课节/班级，detail 只留白名单键（不落作答内容）', async () => {
    const res = await postEvent({
      eventType: 'submit_failed',
      coursewareId,
      attemptId: ownAttemptId,
      errorCode: 'http_500',
      detail: { action: 'submit', status: 500, answer: 'A', studentAnswer: 'B', nested: { x: 1 } },
    });
    expect(res.status, await res.text()).toBe(202);

    const row = db
      .prepare(
        `SELECT courseware_id, attempt_id, student_id, lesson_id, class_id, event_type, error_code, detail_json
           FROM courseware_bridge_events
          WHERE attempt_id = ? AND event_type = 'submit_failed'
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(ownAttemptId) as Record<string, string | null>;
    expect(row).toMatchObject({
      courseware_id: coursewareId,
      attempt_id: ownAttemptId,
      student_id: studentId,
      lesson_id: lessonId,
      class_id: classId,
      event_type: 'submit_failed',
      error_code: 'http_500',
    });
    expect(row.detail_json).toContain('"action":"submit"');
    expect(row.detail_json).not.toContain('answer');
  });

  it('上报他人 attempt 时丢弃 attempt_id，仍按会话记录学生', async () => {
    const res = await postEvent({ eventType: 'ack_timeout', attemptId: otherAttemptId });
    expect(res.status).toBe(202);
    const row = db
      .prepare(
        `SELECT attempt_id, student_id FROM courseware_bridge_events
          WHERE event_type = 'ack_timeout' AND student_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(studentId) as { attempt_id: string | null; student_id: string };
    expect(row.attempt_id).toBeNull();
    expect(row.student_id).toBe(studentId);
  });

  it('sanitize：只保留白名单键与标量，空详情返回 null', () => {
    expect(sanitizeBridgeEventDetail({ answer: 'A', nested: { a: 1 } })).toBeNull();
    expect(sanitizeBridgeEventDetail({ action: 'submit', answer: 'A' })).toBe('{"action":"submit"}');
    expect(sanitizeBridgeEventDetail('raw')).toBeNull();
  });

  it('未知事件在服务层也被拒绝，清理只删过期行', () => {
    expect(recordCoursewareBridgeEvent(db, { eventType: 'nope' })).toBeNull();
    const inserted = recordCoursewareBridgeEvent(db, { eventType: 'legacy_fallback', coursewareId });
    expect(inserted?.id).toBeTruthy();
    expect(cleanupCoursewareBridgeEvents(db, { ttlMs: -1 })).toBeGreaterThan(0);
  });
});
