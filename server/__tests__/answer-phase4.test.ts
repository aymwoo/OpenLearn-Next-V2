/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 统一答题通道 · 阶段 4（投影适配器 + 投影只读 DTO）。
 *
 * 覆盖：
 * 1. 五条投影来源（抢答 / 测评 / 学案活动 / 课件 / 作业）在 `read=unified` 下
 *    可按旧通道主键登记活动并读出 summary / submissions；
 * 2. 匿名测评的提交在统一读面强制 `studentId=null`；
 * 3. 投影会话 `proj:<source>:<nativeId>` 可只读，且按 `reveal_policy` 裁剪分数；
 * 4. 投影只读：不产生 `answer_sessions / answer_responses` 行；
 * 5. `read=legacy` 时整组新端点（含投影会话）404。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerAnswerRoutes } from '../routes/answers.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { setRuntimePolicies } from '../services/runtime-policies.js';
import { ensureTestSchema } from './helpers/test-schema.js';

const NOW = Date.now();

const ids = {
  classA: 'cls-ans4-a',
  lessonA: 'les-ans4-a',
  sessionA: 'cs-ans4-a',
  teacher: 'usr-ans4-t',
  studentA: 'stu-ans4-a',
  studentB: 'stu-ans4-b',
  buzzer: 'bz-ans4',
  assessment: 'as-ans4',
  assignment: 'aa-asg-ans4',
  item1: 'ai-ans4-1',
  attemptNamed: 'att-ans4-named',
  attemptAnon: 'att-ans4-anon',
  xuean: 'la-ans4',
  courseware: 'cw-ans4',
  cwAttempt: 'cwa-ans4',
  surfaceAssignment: 'asg-ans4',
  surface: 'ls-ans4',
  surfaceAttempt: 'lsa-ans4',
};

const tokens = {
  teacher: 'tok-ans4-t',
  studentA: 'tok-ans4-sa',
  studentB: 'tok-ans4-sb',
};

let server: Server;
let baseUrl: string;
const db = kernelContainer.db;

const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });
const get = (urlPath: string, token: string) => fetch(`${baseUrl}${urlPath}`, { headers: cookie(token) });

function setRead(mode: 'legacy' | 'unified'): void {
  setRuntimePolicies(db, { answerChannel: { read: mode } as any });
}

function countProjectionRows(): { sessions: number; responses: number } {
  const sessions = db
    .prepare(
      "SELECT COUNT(*) AS n FROM answer_sessions WHERE activity_id IN (SELECT id FROM answer_activities WHERE mode = 'projection')",
    )
    .get() as { n: number };
  const responses = db
    .prepare(
      `SELECT COUNT(*) AS n FROM answer_responses WHERE session_id IN (
         SELECT s.id FROM answer_sessions s JOIN answer_activities a ON a.id = s.activity_id WHERE a.mode = 'projection')`,
    )
    .get() as { n: number };
  return { sessions: sessions.n, responses: responses.n };
}

async function activityOf(sourceType: string, sourceId: string): Promise<any> {
  const res = await get(
    `/api/answer-activities/by-source/${sourceType}/${encodeURIComponent(sourceId)}`,
    tokens.teacher,
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as any;
  return body.activity;
}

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
  insertUser.run(ids.teacher, 'ans4_t', 'x', 'teacher', '阶段4教师', NOW);
  insertUser.run(ids.studentA, 'ans4_sa', 'x', 'student', '阶段4学生甲', NOW);
  insertUser.run(ids.studentB, 'ans4_sb', 'x', 'student', '阶段4学生乙', NOW);

  db.prepare('INSERT OR REPLACE INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
    ids.classA,
    '阶段4班',
    ids.teacher,
    NOW,
  );
  const insertStudent = db.prepare(
    'INSERT OR REPLACE INTO students (id, name, student_number, created_at) VALUES (?, ?, ?, ?)',
  );
  insertStudent.run(ids.studentA, '阶段4学生甲', 'ans4-sa', NOW);
  insertStudent.run(ids.studentB, '阶段4学生乙', 'ans4-sb', NOW);
  const enroll = db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)');
  enroll.run(ids.classA, ids.studentA, NOW);
  enroll.run(ids.classA, ids.studentB, NOW);

  db.prepare(
    'INSERT OR REPLACE INTO lessons (id, title, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(ids.lessonA, '阶段4课节', ids.teacher, NOW, NOW);

  db.prepare(
    `INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, started_at)
     VALUES (?, ?, ?, ?, 'IN_CLASS_TEACHING', '4321', ?, ?)
     ON CONFLICT(id) DO UPDATE SET stage = excluded.stage`,
  ).run(ids.sessionA, ids.lessonA, ids.classA, ids.teacher, NOW, NOW);

  // 抢答：已有唯一赢家
  db.prepare(
    `INSERT OR REPLACE INTO classroom_buzzers
       (id, session_id, lesson_id, title, status, winner_student_id, winner_student_name, winner_response_time_ms, created_at)
     VALUES (?, ?, ?, '阶段4抢答', 'LOCKED', ?, '阶段4学生甲', 880, ?)`,
  ).run(ids.buzzer, ids.sessionA, ids.lessonA, ids.studentA, NOW);

  // 测评：一份布置 + 一道题 + 实名 / 匿名各一次作答
  db.prepare(
    `INSERT OR REPLACE INTO assessments (id, kind, title, owner_id, settings_json, status, created_at, updated_at)
     VALUES (?, 'quiz', '阶段4测评', ?, '{"anonymous":false}', 'published', ?, ?)`,
  ).run(ids.assessment, ids.teacher, NOW, NOW);
  db.prepare(
    `INSERT OR REPLACE INTO assessment_assignments
       (id, assessment_id, class_id, lesson_id, session_id, status, score_released, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', 0, ?, ?)`,
  ).run(ids.assignment, ids.assessment, ids.classA, ids.lessonA, ids.sessionA, ids.teacher, NOW);
  db.prepare(
    `INSERT OR REPLACE INTO assessment_items
       (id, assessment_id, sort_order, type, stem, config_json, max_score)
     VALUES (?, ?, 1, 'single_choice', '阶段4题目', '{}', 5)`,
  ).run(ids.item1, ids.assessment);
  db.prepare(
    `INSERT OR REPLACE INTO assessment_attempts
       (id, assignment_id, student_id, attempt_no, status, started_at, submitted_at, score, max_score, needs_manual_review)
     VALUES (?, ?, ?, 1, 'submitted', ?, ?, 5, 5, 0)`,
  ).run(ids.attemptNamed, ids.assignment, ids.studentA, NOW, NOW);
  db.prepare(
    `INSERT OR REPLACE INTO assessment_answers
       (attempt_id, item_id, answer_json, score, max_score, is_correct, grader, updated_at)
     VALUES (?, ?, '"A"', 5, 5, 1, 'auto', ?)`,
  ).run(ids.attemptNamed, ids.item1, NOW);
  db.prepare(
    `INSERT OR REPLACE INTO assessment_attempts
       (id, assignment_id, student_id, anon_key, attempt_no, status, started_at, submitted_at, score, max_score, needs_manual_review)
     VALUES (?, ?, NULL, 'anon-key-ans4', 1, 'submitted', ?, ?, 3, 5, 0)`,
  ).run(ids.attemptAnon, ids.assignment, NOW, NOW);
  db.prepare(
    `INSERT OR REPLACE INTO assessment_answers
       (attempt_id, item_id, answer_json, score, max_score, is_correct, grader, updated_at)
     VALUES (?, ?, '"B"', 3, 5, 0, 'auto', ?)`,
  ).run(ids.attemptAnon, ids.item1, NOW);

  // 学案活动
  db.prepare(
    `INSERT OR REPLACE INTO lesson_activities
       (id, lesson_id, order_index, type, title, config_json, required, visible, created_at, updated_at)
     VALUES (?, ?, 1, 'form', '阶段4学案活动', '{}', 1, 1, ?, ?)`,
  ).run(ids.xuean, ids.lessonA, NOW, NOW);
  db.prepare(
    `INSERT OR REPLACE INTO activity_progress
       (activity_id, student_id, status, progress_percent, verified, score, last_activity_at)
     VALUES (?, ?, 'submitted', 100, 1, 90, ?)`,
  ).run(ids.xuean, ids.studentA, NOW);

  // 课件
  db.prepare(
    'INSERT OR REPLACE INTO courseware (id, uuid, name, type, entry, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(ids.courseware, 'uuid-ans4-cw', '阶段4课件', 'h5p', 'index.html', NOW);
  db.prepare(
    `INSERT OR REPLACE INTO courseware_attempt (id, courseware_id, student_id, started_at, finished_at, status, lesson_id)
     VALUES (?, ?, ?, ?, ?, 'submitted', ?)`,
  ).run(ids.cwAttempt, ids.courseware, ids.studentA, NOW, NOW, ids.lessonA);
  db.prepare(
    `INSERT OR REPLACE INTO submission_result (id, attempt_id, score, comment, completion, extra_json)
     VALUES (?, ?, 80, '不错', 0.8, '{}')`,
  ).run('sr-ans4', ids.cwAttempt);

  // 作业（作业定义 + Surface attempt）
  db.prepare(
    `INSERT OR REPLACE INTO assignments (id, class_id, lesson_id, title, description, content, created_at)
     VALUES (?, ?, ?, '阶段4作业', '', '', ?)`,
  ).run(ids.surfaceAssignment, ids.classA, ids.lessonA, NOW);
  db.prepare(
    `INSERT OR REPLACE INTO learning_surfaces (id, lesson_id, kind, owner_id, content_ref_json, created_at, updated_at)
     VALUES (?, ?, 'assignment', ?, '{}', ?, ?)`,
  ).run(ids.surface, ids.lessonA, ids.surfaceAssignment, NOW, NOW);
  db.prepare(
    `INSERT OR REPLACE INTO learning_surface_attempts
       (id, lesson_id, surface_id, student_id, attempt_no, renderer_id, status, auto_score, score, max_score,
        completion, state_json, is_preview, submitted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'form', 'submitted', 0, 85, 100, 1, '{}', 0, ?, ?, ?)`,
  ).run(ids.surfaceAttempt, ids.lessonA, ids.surface, ids.studentB, NOW, NOW, NOW);

  setRead('unified');
});

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));

  const projectionSources = [
    ids.buzzer,
    ids.assignment,
    ids.xuean,
    `${ids.courseware}:${ids.lessonA}`,
    ids.surfaceAssignment,
  ];
  for (const sourceId of projectionSources) {
    db.prepare('DELETE FROM answer_activities WHERE source_id = ?').run(sourceId);
  }

  db.prepare('DELETE FROM assessment_answers WHERE attempt_id IN (?, ?)').run(ids.attemptNamed, ids.attemptAnon);
  db.prepare('DELETE FROM assessment_attempts WHERE id IN (?, ?)').run(ids.attemptNamed, ids.attemptAnon);
  db.prepare('DELETE FROM assessment_items WHERE id = ?').run(ids.item1);
  db.prepare('DELETE FROM assessment_assignments WHERE id = ?').run(ids.assignment);
  db.prepare('DELETE FROM assessments WHERE id = ?').run(ids.assessment);
  db.prepare('DELETE FROM activity_progress WHERE activity_id = ?').run(ids.xuean);
  db.prepare('DELETE FROM lesson_activities WHERE id = ?').run(ids.xuean);
  db.prepare('DELETE FROM submission_result WHERE attempt_id = ?').run(ids.cwAttempt);
  db.prepare('DELETE FROM courseware_attempt WHERE id = ?').run(ids.cwAttempt);
  db.prepare('DELETE FROM courseware WHERE id = ?').run(ids.courseware);
  db.prepare('DELETE FROM learning_surface_attempts WHERE id = ?').run(ids.surfaceAttempt);
  db.prepare('DELETE FROM learning_surfaces WHERE id = ?').run(ids.surface);
  db.prepare('DELETE FROM assignments WHERE id = ?').run(ids.surfaceAssignment);
  db.prepare('DELETE FROM classroom_buzzers WHERE id = ?').run(ids.buzzer);
  db.prepare('DELETE FROM classroom_sessions WHERE id = ?').run(ids.sessionA);
  db.prepare('DELETE FROM lessons WHERE id = ?').run(ids.lessonA);
  db.prepare('DELETE FROM class_students WHERE class_id = ?').run(ids.classA);
  db.prepare('DELETE FROM students WHERE id IN (?, ?)').run(ids.studentA, ids.studentB);
  db.prepare('DELETE FROM classes WHERE id = ?').run(ids.classA);
  db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?)').run(tokens.teacher, tokens.studentA, tokens.studentB);
  db.prepare('DELETE FROM users WHERE id IN (?, ?, ?)').run(ids.teacher, ids.studentA, ids.studentB);
  setRuntimePolicies(db, { answerChannel: null });
});

describe('阶段 4 · 投影适配器与统一读面', () => {
  it('抢答：登记投影活动，只投影唯一赢家', async () => {
    const activity = await activityOf('buzzer', ids.buzzer);
    expect(activity).toMatchObject({ sourceType: 'buzzer', mode: 'projection', status: 'closed' });

    const summary = (await (await get(`/api/answer-activities/${activity.id}/summary`, tokens.teacher)).json()) as any;
    expect(summary.summary).toMatchObject({ participantCount: 1, submittedCount: 1, totalItems: 1 });
    expect(summary.summary.distribution).toEqual([{ itemKey: 'buzz', count: 1 }]);

    const submissions = (await (
      await get(`/api/answer-activities/${activity.id}/submissions`, tokens.teacher)
    ).json()) as any;
    expect(submissions.submissions).toHaveLength(1);
    expect(submissions.submissions[0]).toMatchObject({ studentId: ids.studentA, status: 'submitted' });
    expect(submissions.submissions[0].sessionId).toBe(`proj:buzzer:${ids.buzzer}#${ids.studentA}`);
  });

  it('测评：summary / submissions 逐条翻译，匿名提交强制去标识', async () => {
    const activity = await activityOf('assessment', ids.assignment);
    expect(activity).toMatchObject({ sourceType: 'assessment', mode: 'projection', identityMode: 'named' });

    const summary = (await (await get(`/api/answer-activities/${activity.id}/summary`, tokens.teacher)).json()) as any;
    expect(summary.summary).toMatchObject({ participantCount: 2, submittedCount: 2, totalItems: 1 });
    expect(summary.summary.averageScore).toBe(4);
    expect(summary.summary.accuracy).toBe(0.5);

    const submissions = (await (
      await get(`/api/answer-activities/${activity.id}/submissions`, tokens.teacher)
    ).json()) as any;
    const bySession = new Map(submissions.submissions.map((row: any) => [row.sessionId, row]));
    expect(bySession.get(`proj:assessment:${ids.attemptNamed}`)).toMatchObject({
      studentId: ids.studentA,
      score: 5,
    });
    expect(bySession.get(`proj:assessment:${ids.attemptAnon}`)).toMatchObject({ studentId: null, score: 3 });

    // 匿名口径：把活动身份模式改成匿名后，连实名提交也不返回身份
    db.prepare("UPDATE answer_activities SET identity_mode = 'anonymous' WHERE id = ?").run(activity.id);
    const anonymous = (await (
      await get(`/api/answer-activities/${activity.id}/submissions`, tokens.teacher)
    ).json()) as any;
    expect(anonymous.submissions.every((row: any) => row.studentId === null)).toBe(true);
    db.prepare("UPDATE answer_activities SET identity_mode = 'named' WHERE id = ?").run(activity.id);
  });

  it('学案 / 课件 / 作业：按旧通道主键登记并投影', async () => {
    const xuean = await activityOf('xuean_activity', ids.xuean);
    const xueanSummary = (await (
      await get(`/api/answer-activities/${xuean.id}/summary`, tokens.teacher)
    ).json()) as any;
    expect(xueanSummary.summary).toMatchObject({ participantCount: 1, submittedCount: 1, averageScore: 90 });

    const courseware = await activityOf('courseware', `${ids.courseware}:${ids.lessonA}`);
    const cwSummary = (await (
      await get(`/api/answer-activities/${courseware.id}/summary`, tokens.teacher)
    ).json()) as any;
    expect(cwSummary.summary).toMatchObject({ participantCount: 1, submittedCount: 1, averageScore: 80 });
    expect(cwSummary.summary.distribution.map((row: any) => row.itemKey).sort()).toEqual(['completion', 'score']);

    const surface = await activityOf('surface_assignment', ids.surfaceAssignment);
    const surfaceSummary = (await (
      await get(`/api/answer-activities/${surface.id}/summary`, tokens.teacher)
    ).json()) as any;
    expect(surfaceSummary.summary).toMatchObject({ participantCount: 1, submittedCount: 1, averageScore: 85 });
  });

  it('投影会话 proj:<source>:<nativeId> 可只读，并按 reveal_policy 裁剪分数', async () => {
    const projectedId = `proj:assessment:${ids.attemptNamed}`;

    // 未发布成绩 + after_release → 学生看不到分数
    db.prepare('UPDATE assessments SET settings_json = \'{"resultVisibility":"after_release"}\' WHERE id = ?').run(
      ids.assessment,
    );
    let detail = (await (await get(`/api/answer-sessions/${projectedId}`, tokens.studentA)).json()) as any;
    expect(detail.projected).toBe(true);
    expect(detail.session.score).toBeNull();
    expect(detail.responses[0].score).toBeNull();

    // 教师不受 reveal 影响
    detail = (await (await get(`/api/answer-sessions/${projectedId}`, tokens.teacher)).json()) as any;
    expect(detail.session.score).toBe(5);

    // 发布成绩后学生可见分数（after_release + showItemAnalysis=false 默认不给逐题对错）
    db.prepare('UPDATE assessment_assignments SET score_released = 1 WHERE id = ?').run(ids.assignment);
    db.prepare(
      'UPDATE assessments SET settings_json = \'{"resultVisibility":"after_release","showItemAnalysis":false}\' WHERE id = ?',
    ).run(ids.assessment);
    detail = (await (await get(`/api/answer-sessions/${projectedId}`, tokens.studentA)).json()) as any;
    expect(detail.session.score).toBe(5);
    expect(detail.responses[0].score).toBe(5);
    expect(detail.responses[0].isCorrect).toBeNull();

    // 他人不能读（同班也不行：会话级只允许本人 / staff）
    expect((await get(`/api/answer-sessions/${projectedId}`, tokens.studentB)).status).toBe(403);
  });

  it('投影只读：不产生新的 answer_sessions / answer_responses 行', async () => {
    const before = countProjectionRows();
    await activityOf('assessment', ids.assignment);
    await get(`/api/answer-activities/by-source/buzzer/${ids.buzzer}`, tokens.teacher);
    const after = countProjectionRows();
    expect(after).toEqual(before);
    expect(after).toEqual({ sessions: 0, responses: 0 });
  });

  it('read=legacy 时新端点（含投影会话）一律 404', async () => {
    setRead('legacy');
    expect((await get(`/api/answer-activities/by-source/buzzer/${ids.buzzer}`, tokens.teacher)).status).toBe(404);
    expect((await get(`/api/answer-sessions/proj:assessment:${ids.attemptNamed}`, tokens.teacher)).status).toBe(404);
    expect((await get('/api/answer-activities/aa_missing/summary', tokens.teacher)).status).toBe(404);
    setRead('unified');
  });
});
