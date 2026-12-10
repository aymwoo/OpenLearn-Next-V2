/**
 * 课堂活动运行层（Issue IL1C2T 阶段 1）：学案 survey 上大屏的端到端回归。
 *
 * 覆盖：
 *  - 教师从 Cockpit 发起运行实例（只允许 survey / 只能本课活动）；
 *  - 学生端会话快照能看到运行定位信息但不含聚合明细；
 *  - 学生带 runId 提交 → 大屏聚合出现分布/份数；
 *  - 运行结束后提交被拒（409）；伪造 runId 被拒（404）；
 *  - 同一课节只保留一个活跃运行实例。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { type Request } from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerClassroomRoutes } from '../routes/classroom.js';
import { registerLessonActivitiesRoutes } from '../routes/lesson-activities.js';
import { ClassroomRuntimeService } from '../services/classroom-runtime-service.js';
import { ActivityRunService } from '../services/activity-run-service.js';
import { ActivityRegistry } from '../../packages/activity-ecosystem/registry.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { resetClassroomReadCache } from '../utils/ttl-cache.js';
import { ensureTestSchema } from './helpers/test-schema.js';
import type { Server as SocketIOServer } from 'socket.io';

const teacherToken = 'tok-run-teacher';
const teacherId = 'usr-run-teacher';
const classId = 'cls-run-001';
const lessonId = 'lesson-run-001';
const activityId = 'act-run-survey-001';
const student1Token = 'tok-run-stu-1';
const student2Token = 'tok-run-stu-2';
const student1Id = 'run-stu-1';
const student2Id = 'run-stu-2';

const surveyConfig = JSON.stringify({
  description: '',
  questions: [
    { id: 'q1', title: '你更喜欢哪种复习方式？', type: 'single', options: ['看视频', '刷题'], required: true },
    { id: 'q2', title: '给老师的建议', type: 'text', required: false },
  ],
});

interface RunQuestionJson {
  id: string;
  type: string;
  options: string[];
  distribution?: Record<string, number>;
  answered?: number;
}

interface RunViewJson {
  runId: string;
  activityId: string;
  activityTitle: string;
  activityType: string;
  active: boolean;
  participants: number;
  completed: number;
  totalStudents: number | null;
  questions: RunQuestionJson[];
}

interface LaunchJson {
  run?: RunViewJson;
  error?: string;
}

interface StageJson {
  activeActivityRun: RunViewJson | null;
}

interface SessionDetailJson {
  activeActivityRun?: { runId: string; activityId: string; questions?: unknown[] } | null;
}

let app: express.Express;
let server: Server;
let baseUrl: string;
let runService: ActivityRunService;

const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });
const jsonHeaders = (token: string) => ({ 'Content-Type': 'application/json', ...cookie(token) });

const post = (urlPath: string, token: string, body?: Record<string, unknown>) =>
  fetch(`${baseUrl}${urlPath}`, { method: 'POST', headers: jsonHeaders(token), body: JSON.stringify(body ?? {}) });
const get = (urlPath: string, token: string) => fetch(`${baseUrl}${urlPath}`, { headers: cookie(token) });

beforeAll(async () => {
  ensureTestSchema();
  const db = kernelContainer.db;
  const now = Date.now();

  db.prepare(
    'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
  ).run(
    teacherToken,
    JSON.stringify({ userId: teacherId, role: 'teacher', username: 'run_teacher' }),
    now,
    now + 3600_000,
  );
  for (const [token, id] of [
    [student1Token, student1Id],
    [student2Token, student2Id],
  ] as const) {
    db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(token, JSON.stringify({ userId: id, studentId: id, role: 'student', username: id }), now, now + 3600_000);
    db.prepare('INSERT OR REPLACE INTO students (id, name, created_at) VALUES (?, ?, ?)').run(id, `学生-${id}`, now);
    db.prepare('INSERT OR IGNORE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      id,
      now,
    );
  }

  db.prepare(
    'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(classId, '活动运行测试班', 'activity run', 'run-pass', teacherId, now);
  db.prepare(
    'INSERT OR REPLACE INTO lessons (id, title, content, timeline, progress_mode, progress_conditions, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(lessonId, '活动运行测试课', null, null, 'manual', null, teacherId, now, now);
  db.prepare(
    'INSERT OR REPLACE INTO lesson_activities (id, lesson_id, order_index, type, title, config_json, required, visible, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(activityId, lessonId, 0, 'survey', '课前调查：复习偏好', surveyConfig, 0, 1, now, now);

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const token = req.headers.cookie?.match?.(/edu_os_token=([^;]+)/)?.[1];
    const withSession = req as Request & { session?: Record<string, unknown> };
    if (token === teacherToken) {
      withSession.session = { userId: teacherId, role: 'teacher', username: 'run_teacher' };
    } else if (token === student1Token) {
      withSession.session = { userId: student1Id, studentId: student1Id, role: 'student' };
    } else if (token === student2Token) {
      withSession.session = { userId: student2Id, studentId: student2Id, role: 'student' };
    }
    next();
  });

  const noopIo = { emit: () => {}, to: () => ({ emit: () => {} }) } as unknown as SocketIOServer;
  const runtime = new ClassroomRuntimeService(db, noopIo);
  runService = new ActivityRunService(new ActivityRegistry(), db, kernelContainer.eventBus);
  registerClassroomRoutes({ app, io: noopIo } as never, runtime, undefined, runService);
  registerLessonActivitiesRoutes({ app } as never);

  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  const db = kernelContainer.db;
  db.prepare('DELETE FROM activity_runs WHERE lesson_id = ?').run(lessonId);
  db.prepare('DELETE FROM activity_progress WHERE activity_id = ?').run(activityId);
  db.prepare('DELETE FROM classroom_sessions WHERE lesson_id = ?').run(lessonId);
  db.prepare('DELETE FROM lesson_activities WHERE id = ?').run(activityId);
  db.prepare('DELETE FROM class_students WHERE class_id = ?').run(classId);
  db.prepare('DELETE FROM students WHERE id LIKE ?').run('run-stu-%');
  db.prepare('DELETE FROM lessons WHERE id = ?').run(lessonId);
  db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
  db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?)').run(teacherToken, student1Token, student2Token);
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  const db = kernelContainer.db;
  db.prepare('DELETE FROM activity_runs WHERE lesson_id = ?').run(lessonId);
  db.prepare('DELETE FROM activity_progress WHERE activity_id = ?').run(activityId);
  db.prepare('DELETE FROM classroom_sessions WHERE lesson_id = ?').run(lessonId);
  // ActivityRunService 的内存态随实例复用，逐用例清空活跃映射
  for (const run of runService.findActiveByLesson(lessonId)) runService.finishRun(run.runId);
  resetClassroomReadCache();
  // 学生可见课节依赖「课节 ↔ 班级」关联（schedules / classroom_sessions），先建会话
  await startSession();
});

async function startSession() {
  const db = kernelContainer.db;
  const now = Date.now();
  db.prepare(
    `INSERT OR REPLACE INTO classroom_sessions
       (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(`sess-run-${now}`, lessonId, classId, teacherId, 'IN_CLASS_TEACHING', '4821', now, now);
}

async function launchRun(body: Record<string, unknown> = {}) {
  const res = await post(`/api/classroom/sessions/${lessonId}/activity-runs`, teacherToken, {
    activityId,
    durationSeconds: 300,
    ...body,
  });
  return { status: res.status, json: (await res.json()) as LaunchJson };
}

async function submitStudent(token: string, runId?: string) {
  resetClassroomReadCache();
  return post(`/api/lesson-activities/${activityId}/progress`, token, {
    status: 'submitted',
    progressPercent: 100,
    submission: {
      type: 'text',
      content: JSON.stringify({ answers: { q1: '看视频', q2: '多讲例题' } }),
    },
    ...(runId ? { runId } : {}),
  });
}

async function fetchStage() {
  resetClassroomReadCache();
  const res = await get(`/api/classroom/stage/${lessonId}/data`, teacherToken);
  expect(res.status).toBe(200);
  return (await res.json()) as StageJson;
}

describe('课堂活动运行 · 发起', () => {
  it('教师发起 survey 活动，返回统一活动 id 与运行窗口', async () => {
    const { status, json } = await launchRun();
    expect(status).toBe(200);
    expect(json.run?.runId).toMatch(/^run_/);
    expect(json.run?.activityId).toBe(`xuean:${activityId}`);
    expect(json.run?.activityType).toBe('survey');
    expect(json.run?.active).toBe(true);
    expect(json.run?.questions).toHaveLength(2);
  });

  it('非教师不能发起；非本课活动被拒绝', async () => {
    const denied = await post(`/api/classroom/sessions/${lessonId}/activity-runs`, student1Token, { activityId });
    expect(denied.status).toBe(403);

    const missing = await launchRun({ activityId: 'not-in-this-lesson' });
    expect(missing.status).toBe(404);
  });

  it('同一课节只保留一个活跃运行：再次发起会结束旧实例', async () => {
    const first = await launchRun();
    const second = await launchRun();
    expect(second.json.run?.runId).not.toBe(first.json.run?.runId);

    const db = kernelContainer.db;
    const rows = db
      .prepare('SELECT state FROM activity_runs WHERE lesson_id = ? ORDER BY started_at ASC')
      .all(lessonId) as Array<{ state: string }>;
    expect(rows.filter((row) => row.state === 'running')).toHaveLength(1);
    expect(rows.filter((row) => row.state === 'finished').length).toBeGreaterThanOrEqual(1);
  });
});

describe('课堂活动运行 · 学生参与与大屏聚合', () => {
  it('学生会话快照只含定位信息，不含聚合明细', async () => {
    const { json } = await launchRun();
    const res = await get(`/api/classroom/sessions/${lessonId}`, student1Token);
    expect(res.status).toBe(200);
    const detail = (await res.json()) as SessionDetailJson;
    expect(detail.activeActivityRun?.runId).toBe(json.run?.runId);
    expect(detail.activeActivityRun?.activityId).toBe(`xuean:${activityId}`);
    // 学生视图不下发他人聚合
    expect(detail.activeActivityRun?.questions ?? []).toHaveLength(0);
  });

  it('带 runId 提交后，大屏按运行窗口聚合出分布与文本份数', async () => {
    const { json } = await launchRun();
    const submit = await submitStudent(student1Token, json.run?.runId);
    expect(submit.status).toBe(200);

    const stage = await fetchStage();
    const run = stage.activeActivityRun;
    expect(run).toBeTruthy();
    expect(run?.participants).toBe(1);
    expect(run?.completed).toBe(1);
    expect(run?.totalStudents).toBe(2);

    const choice = run?.questions.find((q) => q.id === 'q1');
    expect(choice?.distribution?.['看视频']).toBe(1);
    expect(choice?.distribution?.['刷题']).toBe(0);

    const text = run?.questions.find((q) => q.id === 'q2');
    expect(text?.answered).toBe(1);
    // 文本内容绝不上屏
    expect(JSON.stringify(run)).not.toContain('多讲例题');
  });

  it('运行开始前的历史提交不计入当堂聚合', async () => {
    const legacy = await submitStudent(student1Token);
    expect(legacy.status).toBe(200);

    // 运行窗口按毫秒比较：确保 started_at 严格晚于历史提交的 last_activity_at
    await new Promise((resolve) => setTimeout(resolve, 10));
    const { json } = await launchRun();
    const stage = await fetchStage();
    expect(stage.activeActivityRun?.runId).toBe(json.run?.runId);
    expect(stage.activeActivityRun?.participants).toBe(0);
  });
});

describe('课堂活动运行 · 结束与拒绝', () => {
  it('结束后提交返回 409，大屏不再展示该运行', async () => {
    const { json } = await launchRun();
    const finish = await post(
      `/api/classroom/sessions/${lessonId}/activity-runs/${json.run?.runId}/finish`,
      teacherToken,
      {},
    );
    expect(finish.status).toBe(200);
    const finished = (await finish.json()) as { aggregate: RunViewJson };
    expect(finished.aggregate.active).toBe(false);

    const late = await submitStudent(student1Token, json.run?.runId);
    expect(late.status).toBe(409);

    const stage = await fetchStage();
    expect(stage.activeActivityRun).toBeNull();
  });

  it('伪造 runId 提交返回 404', async () => {
    await launchRun();
    const res = await submitStudent(student1Token, 'run_does_not_exist');
    expect(res.status).toBe(404);
  });

  it('超时的运行即使仍在 running 状态也拒绝提交', async () => {
    const { json } = await launchRun({ durationSeconds: 60 });
    const db = kernelContainer.db;
    db.prepare('UPDATE activity_runs SET started_at = ? WHERE id = ?').run(Date.now() - 120_000, json.run?.runId);

    const res = await submitStudent(student1Token, json.run?.runId);
    expect(res.status).toBe(409);
  });
});
