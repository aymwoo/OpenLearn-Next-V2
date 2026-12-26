/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 归属：答题通道 / Answer Channel —— 统一读面与投影适配器（阶段 4）
 *
 * 覆盖一次完整链路（API 驱动，与 `classroom-exit-ticket.spec.ts` 同口径）：
 * 教师发起投票 → 学生作答（影子双写）→ 大屏统计（统一 summary）→ CSV 导出，
 * 以及 `answerChannel.read=legacy` 时新端点整组 404 的回滚口径。
 *
 * 运行方式与仓库既有 E2E 一致：`pnpm test:e2e e2e/answer-channel.spec.ts`。
 */
import { expect, test, type APIRequestContext } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const LESSON_PREFIX = 'E2E 答题通道课节';
const CLASS_PREFIX = 'E2E 答题通道班级';
const STUDENT_PREFIX = 'STU_ANSWER_CHANNEL_';

const UNIFIED_FLAGS = {
  answerChannel: {
    mode: 'shadow',
    read: 'unified',
    events: 'legacy',
    plugins: false,
    sources: {
      poll: { write: 'shadow', sampleRate: 1 },
      exit_ticket: { write: 'shadow', sampleRate: 1 },
      whiteboard_quiz: { write: 'shadow', sampleRate: 1 },
    },
  },
};

async function loginAdmin(request: APIRequestContext): Promise<void> {
  let res = await request.post('/api/auth/login', {
    data: { entrance: 'teacher', username: 'admin', password: 'admin' },
  });
  if (!res.ok()) {
    res = await request.post('/api/auth/login', {
      data: { entrance: 'teacher', username: 'admin', password: 'AdminPassword123' },
    });
  } else {
    const data = await res.json().catch(() => ({}));
    if (data?.session?.mustChangePassword) {
      await request
        .post('/api/auth/change-password', {
          data: { oldPassword: 'admin', newPassword: 'AdminPassword123' },
        })
        .catch(() => {});
      res = await request.post('/api/auth/login', {
        data: { entrance: 'teacher', username: 'admin', password: 'AdminPassword123' },
      });
    }
  }
  expect(res.ok()).toBeTruthy();
}

async function setFlags(request: APIRequestContext, answerChannel: unknown): Promise<void> {
  const res = await request.put('/api/admin/runtime-policies', { data: { answerChannel } });
  expect(res.ok()).toBeTruthy();
}

/** 直连 DB 清理 E2E 固件（API 删除会受引用关系限制，沿用既有 E2E 的兜底做法）。 */
function purgeAnswerChannelFixtures(): void {
  const dbPath = path.resolve(process.cwd(), 'packages/core/db/educational_os.db');
  if (!fs.existsSync(dbPath)) return;
  const db = new Database(dbPath);
  try {
    const lessons = db.prepare('SELECT id FROM lessons WHERE title LIKE ?').all(`${LESSON_PREFIX}%`) as {
      id: string;
    }[];
    const lessonIds = lessons.map((row) => row.id);
    if (lessonIds.length > 0) {
      const placeholders = lessonIds.map(() => '?').join(',');
      const sessions = db
        .prepare(`SELECT id FROM classroom_sessions WHERE lesson_id IN (${placeholders})`)
        .all(...lessonIds) as { id: string }[];
      const sessionIds = sessions.map((row) => row.id);
      if (sessionIds.length > 0) {
        const sPlaceholders = sessionIds.map(() => '?').join(',');
        const polls = db
          .prepare(`SELECT id FROM classroom_quick_polls WHERE session_id IN (${sPlaceholders})`)
          .all(...sessionIds) as { id: string }[];
        const pollIds = polls.map((row) => row.id);
        if (pollIds.length > 0) {
          const pPlaceholders = pollIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM classroom_poll_votes WHERE poll_id IN (${pPlaceholders})`).run(...pollIds);
          db.prepare(`DELETE FROM classroom_quick_polls WHERE id IN (${pPlaceholders})`).run(...pollIds);
        }
        db.prepare(`DELETE FROM classroom_sessions WHERE id IN (${sPlaceholders})`).run(...sessionIds);
      }
      db.prepare(`DELETE FROM lessons WHERE id IN (${placeholders})`).run(...lessonIds);
    }

    const students = db.prepare('SELECT id FROM students WHERE student_number LIKE ?').all(`${STUDENT_PREFIX}%`) as {
      id: string;
    }[];
    const studentIds = students.map((row) => row.id);
    if (studentIds.length > 0) {
      const placeholders = studentIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM class_students WHERE student_id IN (${placeholders})`).run(...studentIds);
      db.prepare(`DELETE FROM students WHERE id IN (${placeholders})`).run(...studentIds);
    }

    const classes = db.prepare('SELECT id FROM classes WHERE name LIKE ?').all(`${CLASS_PREFIX}%`) as { id: string }[];
    const classIds = classes.map((row) => row.id);
    if (classIds.length > 0) {
      const placeholders = classIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM classes WHERE id IN (${placeholders})`).run(...classIds);
    }
  } finally {
    db.close();
  }
}

test.describe('统一答题通道 · 阶段 4 全链路', () => {
  test.beforeAll(async ({ request }) => {
    purgeAnswerChannelFixtures();
    await loginAdmin(request).catch(() => {});
    await setFlags(request, null).catch(() => {});
  });

  test.afterAll(async ({ request }) => {
    await loginAdmin(request).catch(() => {});
    await setFlags(request, null).catch(() => {});
    purgeAnswerChannelFixtures();
  });

  test('教师发起 → 学生作答 → 大屏统计 → 导出；read=legacy 时新端点 404', async ({ request, playwright }) => {
    test.setTimeout(120_000);
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const lessonTitle = `${LESSON_PREFIX} ${suffix}`;
    const className = `${CLASS_PREFIX} ${suffix}`;
    const stuNum = `${STUDENT_PREFIX}${suffix}`;

    await loginAdmin(request);

    const clsRes = await request.post('/api/classes', { data: { name: className, description: 'Answer Channel E2E' } });
    expect(clsRes.ok()).toBeTruthy();
    const classId = ((await clsRes.json()) as { id: string }).id;

    const lessonRes = await request.post('/api/lessons', {
      data: { title: lessonTitle, content: 'Answer Channel E2E' },
    });
    expect(lessonRes.ok()).toBeTruthy();
    const lessonJson = (await lessonRes.json()) as any;
    const lessonId = lessonJson.result?.lessonId || lessonJson.lessonId || lessonJson.id;
    expect(lessonId).toBeTruthy();

    const initRes = await request.post(`/api/classroom/sessions/${lessonId}/init`, {
      data: { classId, teachingModeId: 'lecture' },
    });
    expect(initRes.ok()).toBeTruthy();

    const stuRes = await request.post('/api/students', {
      data: { name: `答题通道学生_${suffix}`, student_number: stuNum, password: 'password123' },
    });
    expect(stuRes.ok()).toBeTruthy();
    const studentId = ((await stuRes.json()) as { id: string }).id;
    expect((await request.post(`/api/classes/${classId}/students`, { data: { studentId } })).ok()).toBeTruthy();

    // 打开开关：投票双写 + 统一读面（默认全关，显式打开后才产生新端点行为）
    await setFlags(request, UNIFIED_FLAGS.answerChannel);

    const stageRes = await request.post(`/api/classroom/sessions/${lessonId}/stage`, {
      data: { stage: 'IN_CLASS_TEACHING', classId },
    });
    expect(stageRes.ok()).toBeTruthy();

    const pollQuestion = `Answer Channel E2E 投票 ${suffix}`;
    const pollRes = await request.post(`/api/classroom/sessions/${lessonId}/quick-poll`, {
      data: { title: pollQuestion, options: ['A', 'B', 'C', 'D'], type: 'single' },
    });
    expect(pollRes.ok()).toBeTruthy();
    const pollJson = (await pollRes.json()) as any;
    const pollId = pollJson.poll?.id || pollJson.id || pollJson.data?.id;
    expect(pollId).toBeTruthy();

    // 学生用自己的会话作答（影子双写按学生身份落库）
    const studentRequest = await playwright.request.newContext({
      baseURL: test.info().project.use.baseURL,
    });
    try {
      const stuLogin = await studentRequest.post('/api/auth/login', {
        data: { entrance: 'student', studentId: stuNum, password: 'password123' },
      });
      expect(stuLogin.ok()).toBeTruthy();
      const voteRes = await studentRequest.post(`/api/classroom/sessions/${lessonId}/quick-poll/${pollId}/vote`, {
        data: { option: 'B' },
      });
      expect(voteRes.ok()).toBeTruthy();
    } finally {
      await studentRequest.dispose();
    }

    // 大屏统计（大屏 feed 走的聚合接口）仍正常展示本次投票
    const stageData = await request.get(`/api/classroom/stage/${lessonId}/data`);
    expect(stageData.ok()).toBeTruthy();
    const stageJson = (await stageData.json()) as any;
    expect(stageJson.activePoll?.id).toBe(pollId);
    expect(stageJson.activePoll?.totalVotes).toBeGreaterThanOrEqual(1);
    expect(stageJson.activePoll?.distribution?.B).toBeGreaterThanOrEqual(1);

    // 统一读面：by-source → summary
    const activityRes = await request.get(`/api/answer-activities/by-source/poll/${pollId}`);
    expect(activityRes.ok()).toBeTruthy();
    const activity = ((await activityRes.json()) as any).activity;
    expect(activity).toMatchObject({ sourceType: 'poll', mode: 'authoritative', sourceId: pollId });

    const summaryRes = await request.get(`/api/answer-activities/${activity.id}/summary`);
    expect(summaryRes.ok()).toBeTruthy();
    const summary = ((await summaryRes.json()) as any).summary;
    expect(summary.participantCount).toBeGreaterThanOrEqual(1);
    expect(summary.submittedCount).toBeGreaterThanOrEqual(1);
    expect(summary.distribution.find((row: any) => row.itemKey === 'B')?.count).toBeGreaterThanOrEqual(1);

    const submissionsRes = await request.get(`/api/answer-activities/${activity.id}/submissions`);
    expect(submissionsRes.ok()).toBeTruthy();
    const submissions = ((await submissionsRes.json()) as any).submissions as any[];
    expect(submissions.some((row) => row.studentId === studentId)).toBe(true);

    // 导出：CSV 带 BOM 与表头，包含学生编号
    const exportRes = await request.get(`/api/answer-activities/${activity.id}/export`);
    expect(exportRes.ok()).toBeTruthy();
    expect(exportRes.headers()['content-type']).toContain('text/csv');
    const csv = await exportRes.text();
    expect(csv.length).toBeGreaterThan(0);
    expect(csv.replace(/^\uFEFF/, '').split('\n')[0]).toContain('student_id');
    expect(csv).toContain(studentId);

    // 回滚口径：read=legacy 时新端点整组 404（不转调旧读逻辑）
    await setFlags(request, { ...UNIFIED_FLAGS.answerChannel, read: 'legacy' });
    expect((await request.get(`/api/answer-activities/by-source/poll/${pollId}`)).status()).toBe(404);
    expect((await request.get(`/api/answer-activities/${activity.id}/summary`)).status()).toBe(404);
  });
});
