/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 统一答题通道 · 阶段 5（插件扩展面 + 64KB 限额的配套校验）。
 *
 * 覆盖：
 * 1. `answer.type.register`：缺能力被内核 403、前缀不匹配 403、非法 schema 400、重复注册 409；
 * 2. `/api/answer-renderers`：`plugins=false` 时 404；教师拿 schema、学生只拿渲染入口；
 * 3. 插件活动创建 → 学生开卷 → 交卷判分 → 教师摘要，全链路不泄露答案键；
 * 4. 他人不能提交我的会话；`plugins=false` 时插件端点全部 404。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerAnswerRoutes } from '../routes/answers.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { setRuntimePolicies } from '../services/runtime-policies.js';
import { ensureTestSchema } from './helpers/test-schema.js';
import { ANSWER_TYPE_REGISTER_COMMAND, listPluginAnswerTypeMeta } from '../services/answer/answer-plugin.js';
import { answerTypeRegistry } from '../services/answer/answer-type-registry.js';

const NOW = Date.now();
const PLUGIN_ACTOR = 'plugin:ext-answer-demo';
const PLUGIN_ID = 'ext-answer-demo';
const TYPE = `plugin:${PLUGIN_ID}:single_choice`;

const ids = {
  classId: 'cls-ans5-a',
  lessonId: 'les-ans5-a',
  teacher: 'usr-ans5-t',
  studentA: 'stu-ans5-a',
  studentB: 'stu-ans5-b',
  teacherB: 'usr-ans5-t2',
  cwGlobal: 'cw-ans5-global',
  cwGlobalAttempt: 'cwa-ans5-global',
};
const tokens = { teacher: 'tok-ans5-t', studentA: 'tok-ans5-sa', studentB: 'tok-ans5-sb', teacherB: 'tok-ans5-t2' };

let server: Server;
let baseUrl: string;
const db = kernelContainer.db;

const get = (path: string, token: string) =>
  fetch(`${baseUrl}${path}`, { headers: { Cookie: `edu_os_token=${token}` } });
const post = (path: string, token: string, body: unknown) =>
  fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { Cookie: `edu_os_token=${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

function setFlags(patch: Record<string, unknown>): void {
  setRuntimePolicies(db, { answerChannel: patch as never });
}

async function registerType(
  payload: Record<string, unknown>,
  actor = PLUGIN_ACTOR,
): Promise<{ ok: true; value: any } | { ok: false; error: any }> {
  try {
    const cmd = kernelContainer.commandBus.createCommand(ANSWER_TYPE_REGISTER_COMMAND, payload, actor);
    return { ok: true, value: await kernelContainer.commandBus.execute(cmd) };
  } catch (error) {
    return { ok: false, error };
  }
}

const validSpec = {
  type: TYPE,
  version: 1,
  title: '插件单选',
  teacherConfigSchema: { type: 'object', properties: { question: { type: 'string' } } },
  studentRendererUrl: '/plugin-renderers/demo/index.html',
  items: [{ itemKey: 'q1', type: 'choice', payload: { choices: ['A', 'B'] }, answerKey: 'A', maxScore: 10 }],
  grading: { mode: 'exact' },
};

beforeAll(async () => {
  ensureTestSchema();

  const app = express();
  app.use(express.json());
  registerAnswerRoutes({ app, io: { to: () => ({ emit: () => {} }) } } as any);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const exp = NOW + 3_600_000;
  const insertClient = db.prepare(
    'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
  );
  insertClient.run(tokens.teacher, JSON.stringify({ userId: ids.teacher, role: 'teacher' }), NOW, exp);
  insertClient.run(tokens.teacherB, JSON.stringify({ userId: ids.teacherB, role: 'teacher' }), NOW, exp);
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
  insertUser.run(ids.teacher, 'ans5_t', 'x', 'teacher', '阶段5教师', NOW);
  insertUser.run(ids.teacherB, 'ans5_t2', 'x', 'teacher', '阶段5其他教师', NOW);
  insertUser.run(ids.studentA, 'ans5_sa', 'x', 'student', '阶段5学生甲', NOW);
  insertUser.run(ids.studentB, 'ans5_sb', 'x', 'student', '阶段5学生乙', NOW);
  db.prepare('INSERT OR REPLACE INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
    ids.classId,
    '阶段5班',
    ids.teacher,
    NOW,
  );
  const insertStudent = db.prepare(
    'INSERT OR REPLACE INTO students (id, name, student_number, created_at) VALUES (?, ?, ?, ?)',
  );
  insertStudent.run(ids.studentA, '阶段5学生甲', 'ans5-sa', NOW);
  insertStudent.run(ids.studentB, '阶段5学生乙', 'ans5-sb', NOW);
  const enroll = db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)');
  enroll.run(ids.classId, ids.studentA, NOW);
  enroll.run(ids.classId, ids.studentB, NOW);
  db.prepare(
    'INSERT OR REPLACE INTO lessons (id, title, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(ids.lessonId, '阶段5课节', ids.teacher, NOW, NOW);

  setFlags({ mode: 'shadow', read: 'unified', plugins: true });
  kernelContainer.capabilityGuard.grant(PLUGIN_ACTOR, 'answer:type:register');

  // 无课节 / 班级的课件（`:global`）：只有 uploader 能读，其他教师 fail-closed。
  db.prepare(
    `INSERT OR REPLACE INTO courseware (id, uuid, name, type, entry, created_at, uploader_id)
     VALUES (?, ?, '阶段5全局课件', 'html', 'index.html', ?, ?)`,
  ).run(ids.cwGlobal, 'uuid-ans5-global', NOW, ids.teacher);
  db.prepare(
    `INSERT OR REPLACE INTO courseware_attempt (id, courseware_id, student_id, started_at, finished_at, status, lesson_id)
     VALUES (?, ?, ?, ?, ?, 'submitted', NULL)`,
  ).run(ids.cwGlobalAttempt, ids.cwGlobal, ids.studentA, NOW, NOW);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  db.prepare("DELETE FROM answer_activities WHERE source_type = 'plugin'").run();
  db.prepare("DELETE FROM answer_activities WHERE source_type = 'courseware'").run();
  db.prepare('DELETE FROM courseware_attempt WHERE id = ?').run(ids.cwGlobalAttempt);
  db.prepare('DELETE FROM courseware WHERE id = ?').run(ids.cwGlobal);
  db.prepare('DELETE FROM lessons WHERE id = ?').run(ids.lessonId);
  db.prepare('DELETE FROM class_students WHERE class_id = ?').run(ids.classId);
  db.prepare('DELETE FROM students WHERE id IN (?, ?)').run(ids.studentA, ids.studentB);
  db.prepare('DELETE FROM classes WHERE id = ?').run(ids.classId);
  db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?)').run(tokens.teacher, tokens.studentA, tokens.studentB);
  db.prepare('DELETE FROM client_sessions WHERE id = ?').run(tokens.teacherB);
  db.prepare('DELETE FROM users WHERE id IN (?, ?, ?, ?)').run(ids.teacher, ids.teacherB, ids.studentA, ids.studentB);
  kernelContainer.capabilityGuard.revokeAll(PLUGIN_ACTOR);
  answerTypeRegistry.clear();
  setRuntimePolicies(db, { answerChannel: null });
});

describe('阶段 5 · 插件题型注册与沙箱入口', () => {
  it('未授予 answer:type:register 的插件 actor 被内核 403', async () => {
    const res = await registerType(validSpec, 'plugin:ext-no-grant');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.status).toBe(403);
    expect(res.error.code).toBe('COMMAND_CAPABILITY_DENIED');
  });

  it('前缀不匹配 / 非法 schema / 重复注册分别被拒绝', async () => {
    const wrongPrefix = await registerType({ ...validSpec, type: 'plugin:another:single_choice' });
    expect(wrongPrefix.ok).toBe(false);
    if (!wrongPrefix.ok) expect(wrongPrefix.error.code).toBe('ANSWER_TYPE_FORBIDDEN');

    const badSchema = await registerType({
      ...validSpec,
      teacherConfigSchema: { type: 'not-a-json-type' },
    });
    expect(badSchema.ok).toBe(false);
    if (!badSchema.ok) expect(badSchema.error.code).toBe('ANSWER_TYPE_INVALID');

    const ok = await registerType(validSpec);
    expect(ok.ok).toBe(true);
    const duplicate = await registerType(validSpec);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe('TYPE_EXISTS');
  });

  it('课件 :global 仅上传者可读，其他教师 403', async () => {
    const sourceId = `${ids.cwGlobal}:global`;
    const bySource = await get(
      `/api/answer-activities/by-source/courseware/${encodeURIComponent(sourceId)}`,
      tokens.teacher,
    );
    expect(bySource.status).toBe(200);
    const activity = ((await bySource.json()) as any).activity;
    expect(activity).toMatchObject({ sourceType: 'courseware', identityMode: 'named' });

    const summary = await get(`/api/answer-activities/${activity.id}/summary`, tokens.teacher);
    expect(summary.status).toBe(200);
    expect(((await summary.json()) as any).summary).toMatchObject({ participantCount: 1, submittedCount: 1 });

    const otherTeacher = await get(
      `/api/answer-activities/by-source/courseware/${encodeURIComponent(sourceId)}`,
      tokens.teacherB,
    );
    expect(otherTeacher.status).toBe(403);
  });

  it('/api/answer-renderers：教师拿 schema、学生只拿入口', async () => {
    setFlags({ mode: 'shadow', read: 'unified', plugins: false });
    expect((await get('/api/answer-renderers', tokens.teacher)).status).toBe(404);
    setFlags({ mode: 'shadow', read: 'unified', plugins: true });

    const teacherBody = (await (await get('/api/answer-renderers', tokens.teacher)).json()) as any;
    const teacherPlugin = teacherBody.renderers.find((row: any) => row.type === TYPE);
    expect(teacherPlugin).toMatchObject({ kind: 'plugin', studentRendererUrl: '/plugin-renderers/demo/index.html' });
    expect(teacherPlugin.teacherConfigSchema).toBeDefined();

    const studentBody = (await (await get('/api/answer-renderers', tokens.studentA)).json()) as any;
    const studentPlugin = studentBody.renderers.find((row: any) => row.type === TYPE);
    expect(studentPlugin.teacherConfigSchema).toBeUndefined();
    expect(studentPlugin.studentRendererUrl).toBe('/plugin-renderers/demo/index.html');
    expect(listPluginAnswerTypeMeta().map((meta) => meta.type)).toContain(TYPE);
  });
});

describe('阶段 5 · 插件活动全链路', () => {
  let activityId = '';

  it('教师创建活动：答案键落库但不进入响应', async () => {
    const res = await post('/api/answer-activities/plugin', tokens.teacher, {
      type: TYPE,
      title: '阶段5插件活动',
      lessonId: ids.lessonId,
      config: { question: '选 A' },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.activity).toMatchObject({ sourceType: 'plugin', adapter: 'plugin', mode: 'authoritative' });
    expect(body.items).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain('answerKey');
    activityId = body.activity.id;

    const stored = db.prepare('SELECT answer_key_json FROM answer_items WHERE activity_id = ?').get(activityId) as {
      answer_key_json: string;
    };
    expect(JSON.parse(stored.answer_key_json)).toBe('A');

    const studentView = await get(`/api/answer-activities/${activityId}`, tokens.studentA);
    expect(studentView.status).toBe(200);
    expect(await studentView.text()).not.toContain('answerKey');
  });

  it('学生开卷 → 交卷判分 → 教师摘要；他人不能提交', async () => {
    const started = await post(`/api/answer-activities/${activityId}/sessions`, tokens.studentA, {});
    expect(started.ok).toBeTruthy();
    const sessionId = ((await started.json()) as any).sessionId;
    expect(sessionId).toMatch(/^ans_/);

    const wrongStudent = await post(`/api/answer-sessions/${sessionId}/submit`, tokens.studentB, {
      responses: [{ itemKey: 'q1', response: 'A' }],
    });
    expect(wrongStudent.status).toBe(403);

    const submitted = await post(`/api/answer-sessions/${sessionId}/submit`, tokens.studentA, {
      responses: [{ itemKey: 'q1', response: 'A' }],
    });
    expect(submitted.ok).toBeTruthy();
    expect((await submitted.json()) as any).toMatchObject({ status: 'submitted', needsManualReview: false });

    const summary = (await (await get(`/api/answer-activities/${activityId}/summary`, tokens.teacher)).json()) as any;
    expect(summary.summary).toMatchObject({ participantCount: 1, submittedCount: 1, averageScore: 10 });

    const submissions = (await (
      await get(`/api/answer-activities/${activityId}/submissions`, tokens.teacher)
    ).json()) as any;
    expect(submissions.submissions[0].score).toBe(10);
    expect(JSON.stringify(submissions)).not.toContain('answerKey');
  });

  it('plugins=false 时插件端点全部 404', async () => {
    setFlags({ mode: 'shadow', read: 'unified', plugins: false });
    expect((await get('/api/answer-renderers', tokens.teacher)).status).toBe(404);
    expect(
      (
        await post('/api/answer-activities/plugin', tokens.teacher, {
          type: TYPE,
          title: 'x',
          lessonId: ids.lessonId,
        })
      ).status,
    ).toBe(404);
    expect((await post(`/api/answer-activities/${activityId}/sessions`, tokens.studentA, {})).status).toBe(404);
    setFlags({ mode: 'shadow', read: 'unified', plugins: true });
  });
});
