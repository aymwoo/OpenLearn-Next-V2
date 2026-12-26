/**
 * @vitest-environment node
 *
 * 插件写回学生本人活动进度：`xuean.activity_progress.report` + `progress:write`。
 *
 * 守住四件事：
 * 1. 插件 actor 缺 `progress:write` 时被内核 403（默认拒绝）；
 * 2. 学生本人上报可落库，字段与 `POST /api/lesson-activities/:id/progress` 同构；
 * 3. 身份只认宿主绑定的会话（插件传 studentId 覆盖别人 → 403）；
 * 4. 必填字段缺失 / 活动不存在给出可区分的 4xx 错误码。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { registerLessonActivitiesRoutes } from '../routes/lesson-activities.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { runWithLessonViewer } from '../../packages/core/di/lesson-viewer.js';

const db = kernelContainer.db;
const rid = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

const COMMAND = 'xuean.activity_progress.report';
const PLUGIN_ACTOR = 'plugin:ext-video-lesson';
const DENIED_ACTOR = 'plugin:ext-video-unapproved';

let app: express.Express;
let teacherId: string;
let studentId: string;
let classId: string;
let lessonId: string;
let activityId: string;

async function executeReport(
  payload: Record<string, unknown>,
  options: {
    actor?: string;
    viewer?: { userId?: string; studentId?: string; role?: string } | null;
  } = {},
): Promise<{ ok: true; value: unknown } | { ok: false; error: Error & { status?: number; code?: string } }> {
  const bus = kernelContainer.commandBus;
  const actor = options.actor ?? PLUGIN_ACTOR;
  const cmd = bus.createCommand(COMMAND, payload, actor);
  const run = () => bus.execute(cmd);
  try {
    const value =
      options.viewer === null ? await run() : await runWithLessonViewer(options.viewer ?? studentViewer(), run);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: error as Error & { status?: number; code?: string } };
  }
}

const studentViewer = () => ({ userId: studentId, studentId, role: 'student', username: 'video-student' });

beforeAll(() => {
  const now = Date.now();
  teacherId = rid('teach');
  studentId = rid('stu');
  classId = rid('cls');
  lessonId = rid('les');

  db.prepare(
    'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(teacherId, `teacher_${teacherId.slice(-6)}`, 'hash', 'teacher', '视频教师', now);
  db.prepare(
    'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(studentId, `student_${studentId.slice(-6)}`, 'hash', 'student', '视频学生', now);
  db.prepare(
    'INSERT OR REPLACE INTO classes (id, name, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(classId, '视频班', '0000', teacherId, now);
  db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
    classId,
    studentId,
    now,
  );
  db.prepare(
    'INSERT INTO lessons (id, title, content, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(lessonId, '视频课', 'content', teacherId, now, now);
  db.prepare(
    'INSERT OR REPLACE INTO schedules (id, class_id, lesson_id, scheduled_date, time_slot, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(rid('sch'), classId, lessonId, '2026-12-20', 'period1', now);

  activityId = rid('act');
  db.prepare(
    `INSERT INTO lesson_activities (id, lesson_id, order_index, type, title, config_json, required, visible, created_at, updated_at)
     VALUES (?, ?, 0, 'video', '观看视频', '{}', 1, 1, ?, ?)`,
  ).run(activityId, lessonId, now, now);

  // 注册路由的同时会注册 action descriptor + command handler。
  app = express();
  app.use(express.json());
  registerLessonActivitiesRoutes({ app } as Parameters<typeof registerLessonActivitiesRoutes>[0]);

  kernelContainer.capabilityGuard.grant(PLUGIN_ACTOR, 'progress:write');
});

afterAll(() => {
  db.prepare('DELETE FROM activity_progress WHERE activity_id = ?').run(activityId);
  db.prepare('DELETE FROM lesson_activities WHERE lesson_id = ?').run(lessonId);
  db.prepare('DELETE FROM schedules WHERE lesson_id = ?').run(lessonId);
  db.prepare('DELETE FROM lessons WHERE id = ?').run(lessonId);
  db.prepare('DELETE FROM class_students WHERE class_id = ?').run(classId);
  db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
  db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(teacherId, studentId);
  kernelContainer.capabilityGuard.revokeAll(PLUGIN_ACTOR);
  kernelContainer.capabilityGuard.revokeAll(DENIED_ACTOR);
});

describe('xuean.activity_progress.report 命令', () => {
  it('未授予 progress:write 的插件 actor 被 403 拒绝', async () => {
    const res = await executeReport({ activityId, progressPercent: 10 }, { actor: DENIED_ACTOR });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.status).toBe(403);
    expect(res.error.code).toBe('COMMAND_CAPABILITY_DENIED');
  });

  it('学生本人上报后可落库，重复上报更新同一行', async () => {
    const first = await executeReport({ activityId, progressPercent: 30, status: 'in_progress' });
    expect(first.ok).toBe(true);
    if (!first.ok) throw first.error;
    const row = first.value as Record<string, unknown>;
    expect(row.student_id).toBe(studentId);
    expect(Number(row.progress_percent)).toBe(30);
    expect(row.status).toBe('in_progress');
    expect(Number(row.verified)).toBe(0);
    expect(Number(row.revision)).toBeGreaterThan(0);

    const second = await executeReport({ activityId, progressPercent: 100, status: 'submitted' });
    expect(second.ok).toBe(true);
    if (!second.ok) throw second.error;
    expect((second.value as Record<string, unknown>).status).toBe('submitted');

    const count = db
      .prepare('SELECT COUNT(*) AS n FROM activity_progress WHERE activity_id = ? AND student_id = ?')
      .get(activityId, studentId) as { n: number };
    expect(count.n).toBe(1);
  });

  it('越权：payload.studentId 指向他人 → 403', async () => {
    const res = await executeReport({ activityId, progressPercent: 50, studentId: rid('stu_other') });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.status).toBe(403);
    expect(res.error.code).toBe('XUEAN_PROGRESS_FORBIDDEN');
    expect(res.error.message).toContain('another student');
  });

  it('越权：非学生会话（教师）→ 403，且不会代写学生进度', async () => {
    const res = await executeReport(
      { activityId, progressPercent: 50 },
      { viewer: { userId: teacherId, role: 'teacher' } },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('XUEAN_PROGRESS_FORBIDDEN');
    expect(res.error.message).toContain('student');
  });

  it('缺少必填字段 → 400 COMMAND_PAYLOAD_INVALID（内核 schema 校验）', async () => {
    const res = await executeReport({ activityId });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.status).toBe(400);
    expect(res.error.code).toBe('COMMAND_PAYLOAD_INVALID');
    expect(res.error.message).toContain('progressPercent');
  });

  it('学生用户 actor 命中内置角色回退（无需额外授予）', async () => {
    const res = await executeReport({ activityId, progressPercent: 5 }, { actor: `user:${studentId}:student` });
    expect(res.ok).toBe(true);
    if (!res.ok) throw res.error;
    expect((res.value as Record<string, unknown>).student_id).toBe(studentId);
  });

  it('活动不存在 → 404 且错误码可区分', async () => {
    const res = await executeReport({ activityId: rid('act_missing'), progressPercent: 10 });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.status).toBe(404);
    expect(res.error.code).toBe('XUEAN_PROGRESS_ACTIVITY_NOT_FOUND');
  });

  it('学案提交载荷超过 64KB → 400，且不落库', async () => {
    const before = db
      .prepare('SELECT submission_json FROM activity_progress WHERE activity_id = ? AND student_id = ?')
      .get(activityId, studentId) as { submission_json: string | null } | undefined;
    const res = await executeReport({
      activityId,
      progressPercent: 100,
      submission: 'x'.repeat(64 * 1024 + 1),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.status).toBe(400);
    expect(res.error.code).toBe('XUEAN_PROGRESS_INVALID_PAYLOAD');
    const after = db
      .prepare('SELECT submission_json FROM activity_progress WHERE activity_id = ? AND student_id = ?')
      .get(activityId, studentId) as { submission_json: string | null } | undefined;
    expect(after?.submission_json ?? null).toBe(before?.submission_json ?? null);
  });

  it('学案提交载荷结构非法（未知 type / 数组）→ 400', async () => {
    const unknownType = await executeReport({
      activityId,
      progressPercent: 100,
      submission: { type: 'binary', content: 'x' },
    });
    expect(unknownType.ok).toBe(false);
    if (!unknownType.ok) expect(unknownType.error.code).toBe('XUEAN_PROGRESS_INVALID_PAYLOAD');

    const arrayPayload = await executeReport({ activityId, progressPercent: 100, submission: ['x'] });
    expect(arrayPayload.ok).toBe(false);
    if (!arrayPayload.ok) expect(arrayPayload.error.code).toBe('XUEAN_PROGRESS_INVALID_PAYLOAD');
  });

  it('合法对象载荷按 JSON 落库', async () => {
    const res = await executeReport({
      activityId,
      progressPercent: 100,
      status: 'submitted',
      submission: { type: 'text', content: '阶段5提交' },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw res.error;
    const row = db
      .prepare('SELECT submission_json FROM activity_progress WHERE activity_id = ? AND student_id = ?')
      .get(activityId, studentId) as { submission_json: string };
    expect(JSON.parse(row.submission_json)).toEqual({ type: 'text', content: '阶段5提交' });
  });
});
