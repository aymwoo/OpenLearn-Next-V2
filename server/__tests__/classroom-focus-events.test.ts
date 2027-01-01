/**
 * 课堂专注度 · 学生端焦点离开事件（Issue IL7FHS）集成测试。
 *
 * 覆盖四条必须成立的边界：
 *  1. **只在授课中采集** —— 归档 / 课前阶段的课节一律拒收，且不落库；
 *  2. **同一次离开不重复计数** —— blur + visibilitychange 伴生只记一次；
 *  3. **返回收口** —— returned_at / duration_ms 写入，聚合不再计为「未返回」；
 *  4. **归属隔离** —— 学生只能报自己班的课，教师只能读自己班的汇总。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import type Database from 'better-sqlite3';
import { registerClassroomFocusRoutes } from '../routes/classroom-focus.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { ensureTestSchema } from './helpers/test-schema.js';

describe('课堂专注度事件 API (Issue IL7FHS)', () => {
  let server: Server;
  let baseUrl: string;

  const teacher1 = 'usr-focus-teacher-1';
  const teacher2 = 'usr-focus-teacher-2';
  const tokenTeacher1 = 'tok-focus-teacher-1';
  const tokenTeacher2 = 'tok-focus-teacher-2';
  const student1 = 'stu-focus-1';
  const student2 = 'stu-focus-2';
  const student3 = 'stu-focus-3';
  const tokenStudent1 = 'tok-focus-student-1';
  const tokenStudent3 = 'tok-focus-student-3';

  const class1 = 'cls-focus-1';
  const class2 = 'cls-focus-2';
  const lessonTeaching = 'les-focus-teaching';
  const lessonArchived = 'les-focus-archived';
  const lessonOtherClass = 'les-focus-other';

  const sessionTeaching = 'cs_focus_teaching';
  const sessionArchived = 'cs_focus_archived';
  const sessionOtherClass = 'cs_focus_other';

  const academicYear = '2026-2027';
  const db = kernelContainer.db as unknown as Database.Database;

  const call = (method: string, urlPath: string, token: string | null, body?: unknown) =>
    fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Cookie: `edu_os_token=${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const reportUrl = (lessonId: string) => `/api/classroom/sessions/${lessonId}/focus-events`;

  beforeAll(async () => {
    ensureTestSchema();
    const now = Date.now();

    const insertUser = db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertUser.run(teacher1, 'focus_teacher_1', 'placeholder', 'teacher', '教师一', now);
    insertUser.run(teacher2, 'focus_teacher_2', 'placeholder', 'teacher', '教师二', now);

    const insertStudent = db.prepare(
      'INSERT OR REPLACE INTO students (id, student_number, name, created_at) VALUES (?, ?, ?, ?)',
    );
    insertStudent.run(student1, 'STU_FOCUS_1', '学生甲', now);
    insertStudent.run(student2, 'STU_FOCUS_2', '学生乙', now);
    insertStudent.run(student3, 'STU_FOCUS_3', '学生丙', now);

    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    const expiresAt = now + 60 * 60 * 1000;
    insertSession.run(
      tokenTeacher1,
      JSON.stringify({ userId: teacher1, role: 'teacher', username: 'focus_teacher_1' }),
      now,
      expiresAt,
    );
    insertSession.run(
      tokenTeacher2,
      JSON.stringify({ userId: teacher2, role: 'teacher', username: 'focus_teacher_2' }),
      now,
      expiresAt,
    );
    insertSession.run(
      tokenStudent1,
      JSON.stringify({ userId: student1, studentId: student1, role: 'student', username: 'stu_focus_1' }),
      now,
      expiresAt,
    );
    insertSession.run(
      tokenStudent3,
      JSON.stringify({ userId: student3, studentId: student3, role: 'student', username: 'stu_focus_3' }),
      now,
      expiresAt,
    );

    const insertLesson = db.prepare(
      'INSERT OR REPLACE INTO lessons (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
    );
    insertLesson.run(lessonTeaching, '专注度测试课', now, now);
    insertLesson.run(lessonArchived, '已归档课', now, now);
    insertLesson.run(lessonOtherClass, '别班课', now, now);

    const insertClass = db.prepare(
      'INSERT OR REPLACE INTO classes (id, name, created_at, owner_user_id) VALUES (?, ?, ?, ?)',
    );
    insertClass.run(class1, '专注度1班', now, teacher1);
    insertClass.run(class2, '专注度2班', now, teacher2);

    const insertEnrollment = db.prepare(
      'INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)',
    );
    insertEnrollment.run(class1, student1, now);
    insertEnrollment.run(class1, student2, now);
    insertEnrollment.run(class2, student3, now);

    const insertClassroomSession = db.prepare(
      `INSERT OR REPLACE INTO classroom_sessions
         (id, lesson_id, class_id, teacher_id, stage, checkin_code, started_at, ended_at, created_at, academic_year)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertClassroomSession.run(
      sessionTeaching,
      lessonTeaching,
      class1,
      teacher1,
      'IN_CLASS_TEACHING',
      '1234',
      now - 600000,
      null,
      now - 600000,
      academicYear,
    );
    insertClassroomSession.run(
      sessionArchived,
      lessonArchived,
      class1,
      teacher1,
      'ARCHIVED_REPORT',
      '5678',
      now - 86400000,
      now - 82800000,
      now - 86400000,
      academicYear,
    );
    insertClassroomSession.run(
      sessionOtherClass,
      lessonOtherClass,
      class2,
      teacher2,
      'IN_CLASS_TEACHING',
      '9012',
      now - 600000,
      null,
      now - 600000,
      academicYear,
    );

    const app = express();
    app.use(express.json());
    registerClassroomFocusRoutes(app, { db, io: null });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.prepare('DELETE FROM classroom_focus_events WHERE lesson_id IN (?, ?, ?)').run(
      lessonTeaching,
      lessonArchived,
      lessonOtherClass,
    );
  });

  const rowCount = (lessonId: string) =>
    (db.prepare('SELECT COUNT(*) AS c FROM classroom_focus_events WHERE lesson_id = ?').get(lessonId) as { c: number })
      .c;

  it('授课中的课节：学生上报失焦 → 落库为一条未返回区间', async () => {
    const occurredAt = Date.now() - 120000;
    const res = await call('POST', reportUrl(lessonTeaching), tokenStudent1, {
      eventType: 'blur',
      occurredAt,
      studentName: '学生甲',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { accepted: boolean; sessionId: string; eventId: string };
    expect(body.accepted).toBe(true);
    expect(body.sessionId).toBe(sessionTeaching);
    expect(body.eventId).toBeTruthy();

    const row = db.prepare('SELECT * FROM classroom_focus_events WHERE id = ?').get(body.eventId) as {
      returned_at: number | null;
      duration_ms: number | null;
      event_type: string;
    };
    expect(row.event_type).toBe('blur');
    expect(row.returned_at).toBeNull();
    expect(row.duration_ms).toBeNull();
  });

  it('同一次离开的伴生事件（visibilitychange）在合并窗口内不重复落库', async () => {
    const before = rowCount(lessonTeaching);
    const res = await call('POST', reportUrl(lessonTeaching), tokenStudent1, {
      eventType: 'visibilitychange',
      occurredAt: Date.now() - 119000,
    });
    const body = (await res.json()) as { accepted: boolean; reason: string };
    expect(body.accepted).toBe(false);
    expect(body.reason).toBe('DUPLICATE');
    expect(rowCount(lessonTeaching)).toBe(before);
  });

  it('返回事件收口区间并写入 duration_ms，聚合中不再计为未返回', async () => {
    const leftAt = Date.now() - 100000;
    const leftRes = await call('POST', reportUrl(lessonTeaching), tokenStudent1, {
      eventType: 'blur',
      occurredAt: leftAt,
    });
    const left = (await leftRes.json()) as { accepted: boolean };
    expect(left.accepted).toBe(true);

    const returnRes = await call('POST', reportUrl(lessonTeaching), tokenStudent1, {
      eventType: 'return',
      occurredAt: leftAt + 45000,
    });
    const returned = (await returnRes.json()) as { accepted: boolean };
    expect(returned.accepted).toBe(true);

    const closed = db
      .prepare(
        'SELECT returned_at, duration_ms FROM classroom_focus_events WHERE lesson_id = ? AND student_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(lessonTeaching, student1) as { returned_at: number; duration_ms: number };
    expect(closed.duration_ms).toBe(45000);

    const summaryRes = await call('GET', `/api/classroom/sessions/${lessonTeaching}/focus-summary`, tokenTeacher1);
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      totals: { eventCount: number; studentCount: number; awayMs: number; pendingReturnCount: number };
      students: Array<{ studentId: string; awayMs: number; pendingReturn: boolean }>;
    };
    const mine = summary.students.find((item) => item.studentId === student1);
    // 上一条用例遗留的未收口区间会在本次「再次离开」时按时间收口，
    // 因此累计时长 ≥ 本次 45s；精确值由上面的 DB 断言钉住。
    expect(mine?.awayMs).toBeGreaterThanOrEqual(45000);
    expect(mine?.pendingReturn).toBe(false);
    expect(summary.totals.pendingReturnCount).toBe(0);
  });

  it('非授课阶段（已归档课）拒收，且不写任何行', async () => {
    const before = rowCount(lessonArchived);
    const res = await call('POST', reportUrl(lessonArchived), tokenStudent1, { eventType: 'blur' });
    const body = (await res.json()) as { accepted: boolean; reason: string };
    expect(res.status).toBe(200);
    expect(body.accepted).toBe(false);
    expect(body.reason).toBe('NOT_IN_CLASS');
    expect(rowCount(lessonArchived)).toBe(before);
  });

  it('非本班学生不能向别班课节上报（403）', async () => {
    const res = await call('POST', reportUrl(lessonTeaching), tokenStudent3, { eventType: 'blur' });
    expect(res.status).toBe(403);
  });

  it('非法 eventType 直接 400', async () => {
    const res = await call('POST', reportUrl(lessonTeaching), tokenStudent1, { eventType: 'mousemove' });
    expect(res.status).toBe(400);
  });

  it('采集开关只在授课中为 true，并下发隐私告知', async () => {
    const teaching = await call('GET', `/api/classroom/sessions/${lessonTeaching}/focus-tracking`, tokenStudent1);
    const teachingBody = (await teaching.json()) as {
      enabled: boolean;
      privacyNotice: { zh: string; en: string };
      eventTypes: string[];
    };
    expect(teachingBody.enabled).toBe(true);
    expect(teachingBody.privacyNotice.zh.length).toBeGreaterThan(0);
    expect(teachingBody.eventTypes).toEqual(['blur', 'visibilitychange', 'pagehide']);

    const archived = await call('GET', `/api/classroom/sessions/${lessonArchived}/focus-tracking`, tokenStudent1);
    expect(((await archived.json()) as { enabled: boolean }).enabled).toBe(false);
  });

  it('课节汇总只对归属教师开放（别班教师 403）', async () => {
    const own = await call('GET', `/api/classroom/sessions/${lessonTeaching}/focus-summary`, tokenTeacher1);
    expect(own.status).toBe(200);
    const other = await call('GET', `/api/classroom/sessions/${lessonTeaching}/focus-summary`, tokenTeacher2);
    expect(other.status).toBe(403);
  });

  it('学期接口按学生/班级/课节聚合，并按教师归属收窄', async () => {
    const byStudent = await call(
      'GET',
      `/api/classroom/focus-events/semester?academicYear=${academicYear}&groupBy=student`,
      tokenTeacher1,
    );
    expect(byStudent.status).toBe(200);
    const studentBody = (await byStudent.json()) as {
      groupBy: string;
      totals: { eventCount: number; studentCount: number };
      groups: Array<{ studentId: string | null; eventCount: number }>;
    };
    expect(studentBody.groupBy).toBe('student');
    expect(studentBody.totals.studentCount).toBe(1);
    expect(studentBody.groups[0]?.studentId).toBe(student1);

    const byClass = await call(
      'GET',
      `/api/classroom/focus-events/semester?academicYear=${academicYear}&groupBy=class`,
      tokenTeacher1,
    );
    const classBody = (await byClass.json()) as { groups: Array<{ classId: string | null; className: string | null }> };
    expect(classBody.groups[0]?.classId).toBe(class1);
    expect(classBody.groups[0]?.className).toBe('专注度1班');

    const byLesson = await call(
      'GET',
      `/api/classroom/focus-events/semester?academicYear=${academicYear}&groupBy=lesson`,
      tokenTeacher1,
    );
    const lessonBody = (await byLesson.json()) as {
      groups: Array<{ lessonId: string | null; lessonTitle: string | null }>;
    };
    expect(lessonBody.groups[0]?.lessonId).toBe(lessonTeaching);
    expect(lessonBody.groups[0]?.lessonTitle).toBe('专注度测试课');

    // 归属隔离：教师二读不到教师一班的数据
    const teacher2View = await call(
      'GET',
      `/api/classroom/focus-events/semester?academicYear=${academicYear}&groupBy=student`,
      tokenTeacher2,
    );
    const teacher2Body = (await teacher2View.json()) as { totals: { eventCount: number } };
    expect(teacher2Body.totals.eventCount).toBe(0);

    // 非管理员指定别班 classId 一律 403
    const crossClass = await call('GET', `/api/classroom/focus-events/semester?classId=${class2}`, tokenTeacher1);
    expect(crossClass.status).toBe(403);
  });

  it('学生不能读取学期汇总（角色门禁）', async () => {
    const res = await call('GET', `/api/classroom/focus-events/semester`, tokenStudent1);
    expect(res.status).toBe(403);
  });
});
