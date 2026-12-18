/**
 * 归属：课节 / 课堂流转 —— 课节进入课堂与身份切换流程
 *
 * Issue #230：CI 改为跑 e2e/ 下**全部**用例（pnpm test:e2e），
 * 本注释用于标明该用例覆盖的能力域 —— 新增用例时按同一口径挂靠。
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { enterEntryPortal } from './fixtures/classroom-entry';

function purgeLessonClassroomFlowFromDb() {
  const dbPath = path.resolve(process.cwd(), 'packages/core/db/educational_os.db');
  if (!fs.existsSync(dbPath)) return;
  const db = new Database(dbPath);
  try {
    const e2eLessons = db.prepare("SELECT id FROM lessons WHERE title LIKE 'E2E 课程编辑与开课%'").all() as {
      id: string;
    }[];

    if (e2eLessons.length > 0) {
      const lessonIds = e2eLessons.map((l) => l.id);
      const placeholders = lessonIds.map(() => '?').join(',');

      db.prepare(`DELETE FROM whiteboard_elements WHERE lesson_id IN (${placeholders})`).run(...lessonIds);
      db.prepare(`DELETE FROM student_lesson_progress WHERE lesson_id IN (${placeholders})`).run(...lessonIds);
      db.prepare(`DELETE FROM schedules WHERE lesson_id IN (${placeholders})`).run(...lessonIds);
      db.prepare(`DELETE FROM assignments WHERE lesson_id IN (${placeholders})`).run(...lessonIds);
      db.prepare(`DELETE FROM classroom_sessions WHERE lesson_id IN (${placeholders})`).run(...lessonIds);
      db.prepare(`DELETE FROM lessons WHERE id IN (${placeholders})`).run(...lessonIds);
    }

    const e2eClasses = db.prepare("SELECT id FROM classes WHERE name LIKE 'E2E 授课班级%'").all() as { id: string }[];

    if (e2eClasses.length > 0) {
      const classIds = e2eClasses.map((c) => c.id);
      const placeholders = classIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM student_seats WHERE class_id IN (${placeholders})`).run(...classIds);
      db.prepare(`DELETE FROM class_students WHERE class_id IN (${placeholders})`).run(...classIds);
      db.prepare(`DELETE FROM schedules WHERE class_id IN (${placeholders})`).run(...classIds);
      db.prepare(`DELETE FROM classes WHERE id IN (${placeholders})`).run(...classIds);
    }
  } finally {
    db.close();
  }
}

async function cleanupLessonClassroomFlowViaApi(request: APIRequestContext) {
  await request
    .post('/api/auth/login', {
      data: { entrance: 'teacher', username: 'admin', password: 'admin' },
    })
    .catch(() => {});

  try {
    const listRes = await request.get('/api/lessons');
    if (listRes.ok()) {
      const lessons = await listRes.json();
      const arr = Array.isArray(lessons) ? lessons : (lessons as any)?.data || [];
      for (const l of arr) {
        if (l.title?.startsWith('E2E 课程编辑与开课')) {
          await request.delete(`/api/lessons/${encodeURIComponent(l.id)}`).catch(() => {});
        }
      }
    }
  } catch {}

  try {
    const cRes = await request.get('/api/classes');
    if (cRes.ok()) {
      const classes = await cRes.json();
      const arr = Array.isArray(classes) ? classes : [];
      for (const c of arr) {
        if (c.name?.startsWith('E2E 授课班级')) {
          await request.delete(`/api/classes/${encodeURIComponent(c.id)}`).catch(() => {});
        }
      }
    }
  } catch {}
}

async function loginAsAdmin(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('edu_os_tour_completed', 'true');
  });
  await page.goto('/');

  const usernameInput = page.locator('input[placeholder*="教工账户名"]');
  await expect(usernameInput).toBeVisible({ timeout: 15_000 });
  await usernameInput.fill('admin');
  await page.locator('input[placeholder*="输入登录密码"]').fill('admin');
  await page.locator('button:has-text("安全验证登录"), button[type="submit"]').first().click();

  await expect(usernameInput).toBeHidden({ timeout: 15_000 });
  await expect(page.locator('button:has-text("课程管理")').first()).toBeVisible();
}

async function openCourseEditor(page: Page, courseTitle: string): Promise<void> {
  await page.locator('button:has-text("课程管理")').first().click();
  const search = page.getByPlaceholder('Search courses by title...');
  await expect(search).toBeVisible();
  await search.fill(courseTitle);
  // 侧边栏改版后同一标题会同时出现在课程卡片、课堂侧栏与大屏 header；
  // 用课程卡片标题的 test id 定位，避免 strict mode 命中多个节点。
  await page.getByTestId('course-title').filter({ hasText: courseTitle }).first().click();
  await expect(page.getByText(`课程编辑器: ${courseTitle}`)).toBeVisible();
}

async function courseHasSegment(request: APIRequestContext, title: string, segmentTitle: string): Promise<boolean> {
  // Playwright 1.61 的 expect.poll 把轮询函数放在 try/catch 之外调用：
  // 轮询函数一旦抛异常，整条轮询立即中断（不会重试）。
  // 所以这里把瞬时网络错误（连接被 RST、超时）一律吞掉并返回 false，
  // 让轮询继续跑到条件成立为止，而不是让整条用例崩在这里。
  try {
    const response = await request.get('/api/lessons');
    if (!response.ok()) return false;

    const raw = await response.json();
    const lessons = (Array.isArray(raw) ? raw : (raw as any)?.data || []) as Array<{
      title: string;
      timeline?: string | unknown[] | null;
    }>;
    const lesson = lessons.find((item) => item.title === title);
    if (!lesson?.timeline) return false;

    const timeline = typeof lesson.timeline === 'string' ? JSON.parse(lesson.timeline) : lesson.timeline;
    return Array.isArray(timeline) && timeline.some((segment) => segment.title === segmentTitle);
  } catch {
    return false;
  }
}

async function courseHasElement(request: APIRequestContext, lessonId: string, type: string): Promise<boolean> {
  // 同上：瞬时网络错误不应中断 expect.poll 的轮询。
  try {
    const response = await request.get(`/api/lessons/${lessonId}/whiteboard`);
    if (!response.ok()) return false;
    const elements = (await response.json()) as Array<{ type: string }>;
    return Array.isArray(elements) && elements.some((element) => element.type === type);
  } catch {
    return false;
  }
}

test.describe('课程管理与课堂工作流 E2E 测试', () => {
  test.beforeAll(async ({ request }) => {
    await cleanupLessonClassroomFlowViaApi(request);
    purgeLessonClassroomFlowFromDb();
  });

  test.afterAll(async ({ request }) => {
    await cleanupLessonClassroomFlowViaApi(request);
    purgeLessonClassroomFlowFromDb();
  });

  test('管理员可编辑课程、保存回读并按所选班级与模式开课', async ({ page, request }) => {
    test.setTimeout(180_000);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const courseTitle = `E2E 课程编辑与开课 ${suffix}`;
    const className = `E2E 授课班级 ${suffix}`;
    const segmentTitle = `E2E 已保存环节 ${suffix}`;
    const createdClassIds: string[] = [];
    let lessonId: string | null = null;

    try {
      const loginResponse = await request.post('/api/auth/login', {
        data: { entrance: 'teacher', username: 'admin', password: 'admin' },
      });
      expect(loginResponse.ok()).toBeTruthy();

      const classResponse = await request.post('/api/classes', {
        data: { name: className, description: 'Playwright classroom-flow fixture' },
      });
      expect(classResponse.ok()).toBeTruthy();
      const classData = (await classResponse.json()) as { id: string };
      createdClassIds.push(classData.id);

      const lessonResponse = await request.post('/api/lessons', {
        data: { title: courseTitle, content: 'Playwright persistence and classroom flow fixture.' },
      });
      expect(lessonResponse.ok()).toBeTruthy();
      const lessonData = (await lessonResponse.json()) as { result?: { lessonId?: string } };
      lessonId = lessonData.result?.lessonId ?? null;
      expect(lessonId).toBeTruthy();

      await loginAsAdmin(page);
      await openCourseEditor(page, courseTitle);

      await page.getByRole('button', { name: /加环节/ }).click();
      const segmentName = page.getByLabel('环节名称');
      await expect(segmentName).toBeVisible();
      await segmentName.fill(segmentTitle);
      await expect.poll(() => courseHasSegment(request, courseTitle, segmentTitle)).toBe(true);

      // 调色板在主包里，白板是 lazy chunk。不等画布出现就点「添加到画板」，
      // whiteboardRef 还是空的，这次插入会被丢掉，接口里永远看不到元素。
      await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });

      const helloPaletteCard = page
        .locator('[title="点击编辑并添加到画板，或拖拽到画板"]')
        .filter({ hasText: '问候插件' });
      await expect(helloPaletteCard).toBeVisible();
      await helloPaletteCard.click();
      await expect(page.getByText('编辑：问候插件')).toBeVisible();
      await page.getByRole('button', { name: '添加到画板' }).click();
      await expect.poll(() => courseHasElement(request, lessonId!, 'hello-world')).toBe(true);

      await page.getByRole('button', { name: '返回课程库' }).click();
      await openCourseEditor(page, courseTitle);
      await expect(page.getByLabel('环节名称')).toHaveValue(segmentTitle);
      await expect(page.getByText('Hello World 插件')).toBeVisible();
      await expect.poll(() => courseHasElement(request, lessonId!, 'hello-world')).toBe(true);

      await page.locator('button:has-text("互动课堂")').first().click();
      // Issue #91：首屏是「进行中的课堂会话」列表 —— 回到起始门户再开课。
      await enterEntryPortal(page);

      // 当前开课门户是三个下拉 + 「课前检查」按钮（旧「选择授课课程」文案、班级按钮、
      // 讲授式单选已随门户改版移除）。班级按下拉 value（= classId）选，课程由 URL 的
      // `lessonId` 预选。
      const classSelect = page.getByTestId('quick-class-select');
      await expect(classSelect).toBeVisible({ timeout: 15_000 });
      await classSelect.selectOption(classData.id);

      const lessonSelect = page.getByTestId('quick-lesson-select');
      if (!(await lessonSelect.inputValue())) {
        await lessonSelect.selectOption(lessonId!);
      }

      // 教学模式不硬编码 id：从运行库真实数据（内置 + 管理员自定义，服务端合并后返回）
      // 里取，优先匹配「讲授式 / lecture」字样，找不到就取第一个，断言与选中值一致。
      const modesResponse = await request.get('/api/classroom/teaching-modes');
      expect(modesResponse.ok(), `teaching-modes 接口应可用：HTTP ${modesResponse.status()}`).toBe(true);
      const { modes } = (await modesResponse.json()) as {
        modes: { id: string; name: string; nameEn: string | null }[];
      };
      expect(modes.length, '运行库应至少有一个教学模式').toBeGreaterThan(0);
      const teachingMode = modes.find((mode) => /讲授|lecture/i.test(`${mode.name} ${mode.nameEn ?? ''}`)) ?? modes[0];

      const modeSelect = page.getByTestId('quick-mode-select');
      await expect(modeSelect).toBeVisible();
      await modeSelect.selectOption(teachingMode.id);

      await page.getByTestId('quick-preclass').click();
      await expect(page.locator('#pre-class-ready-view')).toBeVisible();

      await expect
        .poll(async () => {
          const response = await request.get(`/api/classroom/sessions/${lessonId}`);
          if (!response.ok()) return null;
          const data = (await response.json()) as { session?: Record<string, unknown> };
          if (!data.session) return null;
          return {
            lesson_id: data.session.lesson_id,
            class_id: data.session.class_id,
            teaching_mode_id: data.session.teaching_mode_id,
            stage: data.session.stage,
          };
        })
        .toEqual({
          lesson_id: lessonId,
          class_id: classData.id,
          teaching_mode_id: teachingMode.id,
          stage: 'PRE_CLASS_READY',
        });
    } finally {
      if (lessonId) {
        await request.delete(`/api/lessons/${lessonId}`).catch(() => undefined);
      }
      for (const classId of createdClassIds) {
        await request.delete(`/api/classes/${classId}`).catch(() => undefined);
      }
    }
  });
});
