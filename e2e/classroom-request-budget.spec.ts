/**
 * 归属：课堂 / 请求预算（P3-6）
 *
 * 目的：给课堂页的 XHR/fetch 数量设上限，防止「事件驱动 + 低频兜底」被后续
 * 改动悄悄改回高频轮询。阈值基于改造后的实测值留出余量；超出即失败。
 *
 * 预算口径：进入授课视图后稳定 60 秒，统计浏览器发出的 `/api/` 请求数。
 * 不含页面加载阶段（首屏一次性请求）与 WebSocket 帧。
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import { enterTeachingView } from './fixtures/classroom-entry';

const DB_PATH = path.resolve(process.cwd(), 'packages/core/db/educational_os.db');

/** 改造后预算：60 秒内课堂页 API 请求上限。 */
export const CLASSROOM_REQUESTS_PER_MINUTE_BUDGET = 150;

const SUFFIX = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const TEACHER_ID = `usr_e2e_budget_${SUFFIX}`;
const TEACHER_USERNAME = `e2e_budget_${SUFFIX}`;
const TEACHER_PASSWORD = 'E2eBudget@Teacher1';
const CLASS_ID = `e2e-class-budget-${SUFFIX}`;
const LESSON_ID = `e2e-lesson-budget-${SUFFIX}`;

function seed() {
  const db = new Database(DB_PATH);
  const now = Date.now();
  try {
    db.prepare(
      `INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at, must_change_password)
       VALUES (?, ?, ?, 'teacher', ?, ?, 0)`,
    ).run(TEACHER_ID, TEACHER_USERNAME, bcrypt.hashSync(TEACHER_PASSWORD, 10), '预算测试教师', now);

    db.prepare(
      `INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(CLASS_ID, `E2E 预算班 ${SUFFIX}`, '课堂请求预算用例', `bdg${SUFFIX.slice(-4)}`, TEACHER_ID, now);

    db.prepare(
      `INSERT OR REPLACE INTO lessons (id, title, content, timeline, progress_mode, created_at, updated_at, creator_id)
       VALUES (?, ?, ?, NULL, 'manual', ?, ?, ?)`,
    ).run(
      LESSON_ID,
      `E2E 预算课 ${SUFFIX}`,
      JSON.stringify({ description: '课堂请求预算用例', objectives: [], elements: [] }),
      now,
      now,
      TEACHER_ID,
    );
  } finally {
    db.close();
  }
}

function cleanup() {
  if (!fs.existsSync(DB_PATH)) return;
  const db = new Database(DB_PATH);
  try {
    db.prepare('DELETE FROM classroom_sessions WHERE lesson_id = ?').run(LESSON_ID);
    db.prepare('DELETE FROM classes WHERE id = ?').run(CLASS_ID);
    db.prepare('DELETE FROM lessons WHERE id = ?').run(LESSON_ID);
    db.prepare('DELETE FROM users WHERE id = ?').run(TEACHER_ID);
  } finally {
    db.close();
  }
}

function countApiRequests(page: Page) {
  const urls: string[] = [];
  page.on('request', (request) => {
    const type = request.resourceType();
    if (type !== 'xhr' && type !== 'fetch') return;
    const url = request.url();
    if (url.includes('/api/')) urls.push(url);
  });
  return {
    urls,
    reset: () => {
      urls.length = 0;
    },
  };
}

async function loginAndEnterClassroom(context: BrowserContext, page: Page) {
  const login = await context.request.post('/api/auth/login', {
    data: { entrance: 'teacher', username: TEACHER_USERNAME, password: TEACHER_PASSWORD },
  });
  expect(login.ok(), '预算测试教师登录应成功').toBeTruthy();

  const init = await context.request.post(`/api/classroom/sessions/${encodeURIComponent(LESSON_ID)}/init`, {
    data: { classId: CLASS_ID, teachingModeId: 'lecture' },
  });
  expect(init.ok(), '初始化课堂会话应成功').toBeTruthy();

  const stage = await context.request.post(`/api/classroom/sessions/${encodeURIComponent(LESSON_ID)}/stage`, {
    data: { stage: 'IN_CLASS_TEACHING', classId: CLASS_ID },
  });
  expect(stage.ok(), '推进到课中应成功').toBeTruthy();

  await page.addInitScript(() => {
    localStorage.setItem('edu_os_tour_completed', 'true');
  });
  await page.goto('/');
  await enterTeachingView(page);
  await expect(page.getByTestId('teacher-whiteboard-tools')).toBeVisible({ timeout: 20_000 });
}

test.describe('课堂页请求预算（P3-6）', () => {
  test.beforeAll(() => seed());
  test.afterAll(() => cleanup());

  test('事件驱动模式下 60 秒 API 请求数不超过预算', async ({ page, context }) => {
    test.setTimeout(120_000);
    const counter = countApiRequests(page);
    await loginAndEnterClassroom(context, page);

    // 等待首屏一次性请求与课堂挂载稳定后再开始计数。
    await page.waitForTimeout(3_000);
    counter.reset();

    await page.waitForTimeout(60_000);

    const total = counter.urls.length;
    console.log(`[classroom-request-budget] 60s API 请求数=${total}`);
    expect(
      total,
      `课堂页 60 秒 API 请求数 ${total} 超出预算 ${CLASSROOM_REQUESTS_PER_MINUTE_BUDGET}：\n${counter.urls.join('\n')}`,
    ).toBeLessThanOrEqual(CLASSROOM_REQUESTS_PER_MINUTE_BUDGET);
  });
});
