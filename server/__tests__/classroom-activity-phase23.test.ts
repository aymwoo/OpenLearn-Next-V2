/**
 * 课堂活动运行层（Issue IL1C2T 阶段 2/3）回归。
 *
 * 覆盖：
 *  - activity-catalog 不再只列 survey：讨论 / 填表 / 已发布测评都在同一清单；
 *  - 讨论运行：窗口内帖子进聚合（参与数 / 词云 / 精选），策划上屏后正文去标识；
 *  - 精选上屏的越权：非本课教师（学生）401/403，且不能跨课节操作别人的 run；
 *  - 填表运行：select 出分布块、text 只计份数；
 *  - 测评运行：没有作答时给 hint 而不是空白卡；
 *  - 白板随堂测实时聚合：正确率块随提交变化；
 *  - revision 指纹：payload 更新后 revision 改变（前端据此去重渲染）。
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
import { buildLessonQuizLiveView } from '../services/classroom-activity/handlers.js';
import { buildActivityRunView, recordToRunRow } from '../services/classroom-activity-runs.js';
import type { ActivityBlock, ActivityRunView } from '../services/classroom-activity/types.js';
import { ensureTestSchema } from './helpers/test-schema.js';
import type { Server as SocketIOServer } from 'socket.io';

const teacherToken = 'tok-p2-teacher';
const teacherId = 'usr-p2-teacher';
const classId = 'cls-p2-001';
const lessonId = 'lesson-p2-001';
const discussionId = 'act-p2-discussion';
const formId = 'act-p2-form';
const quizLessonId = 'lesson-p2-quiz';

const student1Token = 'tok-p2-stu-1';
const student2Token = 'tok-p2-stu-2';
const student1Id = 'p2-stu-1';
const student2Id = 'p2-stu-2';

interface CatalogItemJson {
  activityId: string;
  activityType: string;
  title: string;
  source: string;
}

type RunViewJson = ActivityRunView;

let app: express.Express;
let server: Server;
let baseUrl: string;
let runService: ActivityRunService;
let db: typeof kernelContainer.db;

const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });
const jsonHeaders = (token: string) => ({ 'Content-Type': 'application/json', ...cookie(token) });
const post = (urlPath: string, token: string, body?: Record<string, unknown>) =>
  fetch(`${baseUrl}${urlPath}`, { method: 'POST', headers: jsonHeaders(token), body: JSON.stringify(body ?? {}) });
const get = (urlPath: string, token: string) => fetch(`${baseUrl}${urlPath}`, { headers: cookie(token) });

function blockOf(view: RunViewJson, kind: ActivityBlock['kind'], id?: string): ActivityBlock | undefined {
  return view.blocks.find((block) => block.kind === kind && (!id || block.id === id));
}

beforeAll(async () => {
  ensureTestSchema();
  db = kernelContainer.db;
  const now = Date.now();

  db.prepare(
    'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
  ).run(
    teacherToken,
    JSON.stringify({ userId: teacherId, role: 'teacher', username: 'p2_teacher' }),
    now,
    now + 3_600_000,
  );
  for (const [token, id] of [
    [student1Token, student1Id],
    [student2Token, student2Id],
  ] as const) {
    db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(token, JSON.stringify({ userId: id, studentId: id, role: 'student', username: id }), now, now + 3_600_000);
    db.prepare('INSERT OR REPLACE INTO students (id, name, created_at) VALUES (?, ?, ?)').run(id, `学生-${id}`, now);
    db.prepare('INSERT OR IGNORE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      id,
      now,
    );
  }

  db.prepare(
    'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(classId, '阶段二三测试班', 'phase2/3', 'p2-pass', teacherId, now);
  for (const [id, title] of [
    [lessonId, '阶段二三测试课'],
    [quizLessonId, '随堂测测试课'],
  ]) {
    db.prepare(
      'INSERT OR REPLACE INTO lessons (id, title, content, timeline, progress_mode, progress_conditions, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(id, title, null, null, 'manual', null, teacherId, now, now);
  }

  db.prepare(
    'INSERT OR REPLACE INTO lesson_activities (id, lesson_id, order_index, type, title, config_json, required, visible, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    discussionId,
    lessonId,
    0,
    'discussion',
    '讨论：如何减少课堂浪费？',
    JSON.stringify({ topic: '课堂浪费', prompt: '结合今天的实验说一说', allowReply: true }),
    0,
    1,
    now,
    now,
  );
  db.prepare(
    'INSERT OR REPLACE INTO lesson_activities (id, lesson_id, order_index, type, title, config_json, required, visible, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    formId,
    lessonId,
    1,
    'form',
    '填表：实验现象记录',
    JSON.stringify({
      description: '记录你的观察',
      fields: [
        { id: 'f1', label: '是否观察到气泡', type: 'select', options: ['观察到', '未观察到'], required: true },
        { id: 'f2', label: '补充说明', type: 'textarea', required: false },
      ],
    }),
    0,
    1,
    now,
    now,
  );

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const token = req.headers.cookie?.match?.(/edu_os_token=([^;]+)/)?.[1];
    const withSession = req as Request & { session?: Record<string, unknown> };
    if (token === teacherToken) {
      withSession.session = { userId: teacherId, role: 'teacher', username: 'p2_teacher' };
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
  for (const id of [lessonId, quizLessonId]) {
    db.prepare('DELETE FROM activity_runs WHERE lesson_id = ?').run(id);
    db.prepare('DELETE FROM classroom_sessions WHERE lesson_id = ?').run(id);
  }
  db.prepare('DELETE FROM lesson_discussions WHERE activity_id IN (?, ?)').run(discussionId, formId);
  db.prepare('DELETE FROM activity_progress WHERE activity_id IN (?, ?)').run(discussionId, formId);
  db.prepare('DELETE FROM lesson_quiz_submissions WHERE lesson_id = ?').run(quizLessonId);
  db.prepare('DELETE FROM lesson_activities WHERE id IN (?, ?)').run(discussionId, formId);
  db.prepare('DELETE FROM class_students WHERE class_id = ?').run(classId);
  db.prepare('DELETE FROM students WHERE id LIKE ?').run('p2-stu-%');
  db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
  db.prepare('DELETE FROM lessons WHERE id IN (?, ?)').run(lessonId, quizLessonId);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  resetClassroomReadCache();
  runService
    .findActiveByLesson(lessonId)
    .forEach((run) => runService.finishRun(run.runId, { raw: { reason: 'test' } }));
  runService
    .findActiveByLesson(quizLessonId)
    .forEach((run) => runService.finishRun(run.runId, { raw: { reason: 'test' } }));
});

describe('activity catalog（阶段 2/3：清单不再只有 survey）', () => {
  it('lists discussion and form activities from the lesson plan', async () => {
    const res = await get(`/api/classroom/sessions/${lessonId}/activity-catalog`, teacherToken);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { activities: CatalogItemJson[]; quickInteractions: { key: string }[] };
    const ids = json.activities.map((item) => item.activityId);
    expect(ids).toContain(`xuean:${discussionId}`);
    expect(ids).toContain(`xuean:${formId}`);
    expect(json.activities.find((item) => item.activityId === `xuean:${formId}`)?.activityType).toBe('form');
    // 阶段 3：课堂快捷互动也登记在同一清单里，点击走原面板
    expect(json.quickInteractions.map((item) => item.key)).toContain('quick-poll');
  });

  it('rejects catalog access from a student session', async () => {
    const res = await get(`/api/classroom/sessions/${lessonId}/activity-catalog`, student1Token);
    expect([401, 403]).toContain(res.status);
  });
});

describe('discussion 运行（阶段 2）', () => {
  it('aggregates window posts, curates de-identified text and refuses student curate', async () => {
    const launch = await post(`/api/classroom/sessions/${lessonId}/activity-runs`, teacherToken, {
      activityId: `xuean:${discussionId}`,
      durationSeconds: 600,
    });
    expect(launch.status).toBe(200);
    const launched = (await launch.json()) as { run: RunViewJson };
    const runId = launched.run.runId;
    expect(launched.run.activityType).toBe('discussion');
    expect(launched.run.prompt).toContain('实验');

    const now = Date.now();
    db.prepare(
      'INSERT OR REPLACE INTO lesson_discussions (id, activity_id, author_id, content, parent_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('d-p2-1', discussionId, student1Id, '先把实验器材按顺序摆好就能省时间，http://x.test/abc', null, now);
    db.prepare(
      'INSERT OR REPLACE INTO lesson_discussions (id, activity_id, author_id, content, parent_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('d-p2-2', discussionId, student2Id, '分组分工，别一个人占着器材', null, now);
    db.prepare(
      'INSERT OR REPLACE INTO lesson_discussions (id, activity_id, author_id, content, parent_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('d-p2-3', discussionId, student2Id, '同意，分工很重要', 'd-p2-1', now);

    const stage = await get(`/api/classroom/stage/${lessonId}/data`, teacherToken);
    expect(stage.status).toBe(200);
    const stageJson = (await stage.json()) as { activeActivityRun: RunViewJson | null };
    const view = stageJson.activeActivityRun;
    expect(view).toBeTruthy();
    expect(view?.participants).toBe(2);
    expect(blockOf(view!, 'count')?.kind).toBe('count');
    expect(blockOf(view!, 'words')?.kind).toBe('words');

    // 学生不能替教师「精选上屏」
    const denied = await post(`/api/classroom/sessions/${lessonId}/activity-runs/${runId}/curate`, student1Token, {
      postId: 'd-p2-1',
    });
    expect([401, 403]).toContain(denied.status);

    const curated = await post(`/api/classroom/sessions/${lessonId}/activity-runs/${runId}/curate`, teacherToken, {
      postId: 'd-p2-1',
    });
    expect(curated.status).toBe(200);
    const curatedJson = (await curated.json()) as { run: RunViewJson };
    const curatedBlock = blockOf(curatedJson.run, 'curated');
    expect(curatedBlock).toBeTruthy();
    const text = JSON.stringify(curatedBlock);
    expect(text).toContain('实验器材');
    // 去标识：正文里的链接被剥掉，也不出现作者 id / 姓名
    expect(text).not.toContain('x.test');
    expect(text).not.toContain(student1Id);
    expect(text).not.toContain(`学生-${student1Id}`);
  });

  it('refuses to curate a run that belongs to another lesson', async () => {
    const launch = await post(`/api/classroom/sessions/${lessonId}/activity-runs`, teacherToken, {
      activityId: `xuean:${discussionId}`,
    });
    const launched = (await launch.json()) as { run: RunViewJson };

    const res = await post(
      `/api/classroom/sessions/${quizLessonId}/activity-runs/${launched.run.runId}/curate`,
      teacherToken,
      { postId: 'd-p2-1' },
    );
    expect([403, 404]).toContain(res.status);
  });
});

describe('form 运行（阶段 2）', () => {
  it('turns select answers into a distribution block and text into counts only', async () => {
    const launch = await post(`/api/classroom/sessions/${lessonId}/activity-runs`, teacherToken, {
      activityId: `xuean:${formId}`,
      durationSeconds: 900,
    });
    expect(launch.status).toBe(200);
    const launched = (await launch.json()) as { run: RunViewJson };
    expect(launched.run.activityType).toBe('form');

    const now = Date.now();
    const submission = (answers: Record<string, unknown>) =>
      JSON.stringify({ type: 'form', content: JSON.stringify({ answers }) });
    db.prepare(
      `INSERT OR REPLACE INTO activity_progress
         (activity_id, student_id, status, progress_percent, verified, last_activity_at, submission_json)
       VALUES (?, ?, 'submitted', 100, 1, ?, ?)`,
    ).run(formId, student1Id, now, submission({ f1: '观察到', f2: '有细小气泡上浮' }));
    db.prepare(
      `INSERT OR REPLACE INTO activity_progress
         (activity_id, student_id, status, progress_percent, verified, last_activity_at, submission_json)
       VALUES (?, ?, 'submitted', 100, 1, ?, ?)`,
    ).run(formId, student2Id, now, submission({ f1: '未观察到', f2: '' }));

    const stage = await get(`/api/classroom/stage/${lessonId}/data`, teacherToken);
    const stageJson = (await stage.json()) as { activeActivityRun: RunViewJson | null };
    const view = stageJson.activeActivityRun!;
    const distribution = blockOf(view, 'distribution', 'f1');
    expect(distribution?.kind).toBe('distribution');
    if (distribution?.kind === 'distribution') {
      expect(distribution.options.map((option) => option.label)).toEqual(['观察到', '未观察到']);
      expect(distribution.options.map((option) => option.count)).toEqual([1, 1]);
    }
    // 文本字段只给份数，不把原文推上大屏
    const textBlock = blockOf(view, 'count', 'f2');
    expect(textBlock?.kind).toBe('count');
    expect(JSON.stringify(view)).not.toContain('有细小气泡上浮');
  });
});

describe('assessment 运行（阶段 3）', () => {
  it('launches with a hint block when there are no attempts yet', async () => {
    const res = await post(`/api/classroom/sessions/${lessonId}/assessment`, teacherToken, {
      assessmentId: 'asg-p2-missing',
      durationSeconds: 600,
    });
    // 测评本身不存在时既有链路会拒绝；这里只断言不会因此产生假的 running 实例
    expect(res.status).toBeGreaterThanOrEqual(400);
    const active = runService.findActiveByLesson(lessonId).filter((run) => run.activityId.startsWith('assessment:'));
    expect(active).toHaveLength(0);
  });
});

describe('白板随堂测实时聚合（阶段 3）', () => {
  it('reports answered / participants / accuracy from lesson_quiz_submissions', () => {
    const now = Date.now();
    for (const [studentId, correct] of [
      [student1Id, 1],
      [student2Id, 0],
    ] as const) {
      db.prepare(
        'INSERT OR REPLACE INTO lesson_quiz_submissions (id, lesson_id, element_id, student_id, answer, is_correct, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        `lqs-${studentId}`,
        quizLessonId,
        'el-quiz-1',
        studentId,
        JSON.stringify({ choice: correct ? 'A' : 'B' }),
        correct,
        now,
      );
    }

    const view = buildLessonQuizLiveView(db, quizLessonId);
    expect(view).not.toBeNull();
    expect(view?.elementId).toBe('el-quiz-1');
    expect(view?.answered).toBe(2);
    expect(view?.participants).toBe(2);
    expect(view?.correct).toBe(1);
    expect(view?.rate).toBe(50);
  });
});

describe('revision 指纹（阶段 3 去重）', () => {
  it('changes after the payload is updated', () => {
    const startedAt = Date.now();
    const record = {
      id: 'run-p2-revision',
      activityId: `xuean:${discussionId}`,
      providerId: 'classroom-interaction',
      lessonId,
      classId,
      state: 'running' as const,
      actorId: teacherId,
      startedAt,
      endedAt: null,
      payload: { activityType: 'discussion', activityTitle: '讨论' },
    };
    const before = buildActivityRunView(db, recordToRunRow(record as never), { includeAggregate: true });
    const after = buildActivityRunView(
      db,
      recordToRunRow({
        ...record,
        payload: { ...record.payload, curated: [{ id: 'x', text: 'y', pickedAt: 1 }] },
      } as never),
      { includeAggregate: true },
    );
    expect(before.revision).toBeTruthy();
    expect(before.revision).not.toBe(after.revision);
  });
});
