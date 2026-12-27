/**
 * 归属：课堂 / 教师顶栏 —— 上课界面三档预设、单一主入口与白板工具栏二级分组（Issue IL67I4）
 *
 * 覆盖点：
 * 1. 首次进入默认极简档：抽问 / 投票常驻顶栏，「返回门户」等次级入口收进「更多」；
 * 2. **收起状态的二级分组浮层必须不可见**（回归：浮层本体带 display 工具类会让 UA 的
 *    `[popover]:not(:popover-open){display:none}` 失效，菜单内容悬空并拦掉真实点击）；
 * 3. 「插入」「画布」分组展开后原有功能仍可触达；
 * 4. 三档预设一键切换，专业档恢复平铺顶栏入口。
 *
 * 同时产出 `artifacts/screenshots/il67i4-*.png` 作为 PR 证据。
 */
import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { enterTeachingView } from './fixtures/classroom-entry';

const DB_PATH = path.resolve(process.cwd(), 'packages/core/db/educational_os.db');
const SHOT_DIR = path.resolve(process.cwd(), 'artifacts/screenshots');
const PREFIX = 'IL67I4';

function purge() {
  if (!fs.existsSync(DB_PATH)) return;
  const db = new Database(DB_PATH);
  try {
    const lessons = db.prepare(`SELECT id FROM lessons WHERE title LIKE '${PREFIX}%'`).all() as { id: string }[];
    for (const l of lessons) {
      db.prepare('DELETE FROM classroom_sessions WHERE lesson_id = ?').run(l.id);
      db.prepare('DELETE FROM classroom_feed WHERE lesson_id = ?').run(l.id);
      db.prepare('DELETE FROM lessons WHERE id = ?').run(l.id);
    }
    const classes = db.prepare(`SELECT id FROM classes WHERE name LIKE '${PREFIX}%'`).all() as { id: string }[];
    for (const c of classes) {
      db.prepare('DELETE FROM class_students WHERE class_id = ?').run(c.id);
      db.prepare('DELETE FROM classes WHERE id = ?').run(c.id);
    }
    const students = db.prepare(`SELECT id FROM students WHERE student_number LIKE '${PREFIX}_%'`).all() as {
      id: string;
    }[];
    for (const s of students) {
      db.prepare('DELETE FROM class_students WHERE student_id = ?').run(s.id);
      db.prepare('DELETE FROM students WHERE id = ?').run(s.id);
    }
  } finally {
    db.close();
  }
}

test.describe('教师顶栏三档预设与工具栏二级分组', () => {
  test.beforeAll(async () => {
    purge();
  });

  test.afterAll(async () => {
    purge();
  });

  test('极简档默认收纳、分组浮层收起不可见、三档可切换', async ({ page, request, context }) => {
    test.setTimeout(150_000);
    if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const loginRes = await request.post('/api/auth/login', {
      data: { entrance: 'teacher', username: 'teacher', password: 'teacher' },
    });
    expect(loginRes.ok()).toBeTruthy();

    const lessonRes = await request.post('/api/lessons', {
      data: {
        title: `${PREFIX} 界面预设演示课 ${suffix}`,
        subject: '物理',
        grade: '高一',
        content: '变力做功与微元累加综合探究',
        timeline_segments: JSON.stringify([
          { id: `seg_a_${suffix}`, title: '1. 情境导入与实验演示', duration: '5m', notes: '观察弹簧振子' },
          { id: `seg_b_${suffix}`, title: '2. 微元离散分析与积分推导', duration: '15m', notes: '微元求和' },
        ]),
      },
    });
    expect(lessonRes.ok()).toBeTruthy();
    const lessonJson = await lessonRes.json();
    const lessonId: string = lessonJson.result?.lessonId || lessonJson.lessonId || lessonJson.id;

    const classRes = await request.post('/api/classes', {
      data: { name: `${PREFIX} 演示班级 ${suffix}`, grade: '高一' },
    });
    expect(classRes.ok()).toBeTruthy();
    const classId: string = (await classRes.json()).id;

    const stuRes = await request.post('/api/students', {
      data: { student_number: `${PREFIX}_${suffix}`, name: '演示学生', gender: 'M' },
    });
    expect(stuRes.ok()).toBeTruthy();
    await request.post(`/api/classes/${encodeURIComponent(classId)}/students`, {
      data: { studentId: (await stuRes.json()).id },
    });

    await request.post(`/api/classroom/sessions/${encodeURIComponent(lessonId)}/init`, {
      data: { classId, teachingModeId: 'lecture' },
    });
    await request.post(`/api/classroom/sessions/${encodeURIComponent(lessonId)}/stage`, {
      data: { stage: 'IN_CLASS_TEACHING', classId },
    });

    await context.request.post('/api/auth/login', {
      data: { entrance: 'teacher', username: 'teacher', password: 'teacher' },
    });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.addInitScript(() => {
      localStorage.setItem('edu_os_tour_completed', 'true');
      // 清掉历史档位，保证断言的是「首次进入 = 极简默认」
      localStorage.removeItem('openlearn:classroom-toolbar-visibility:v1');
      localStorage.removeItem('openlearn:classroom-toolbar-visibility:v2');
    });

    await page.goto('/');
    await enterTeachingView(page);
    await expect(page.getByTestId('teacher-whiteboard-tools')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('header-current-stage')).toBeVisible({ timeout: 15_000 });

    // 1) 极简默认：抽问 / 投票常驻，返回门户收进「更多」
    await expect(page.getByTestId('header-quick-poll')).toBeVisible();
    await expect(page.getByTestId('header-roll-call')).toBeVisible();
    await expect(page.locator('#live-classroom-back-to-portal')).toHaveCount(0);
    await expect(page.locator('#live-classroom-lesson-select')).toHaveCount(0);
    await page.screenshot({ path: path.join(SHOT_DIR, 'il67i4-01-header-minimal.png') });

    // 2) 回归：二级分组浮层收起时必须不可见（曾因浮层本体带 display:flex 而悬空拦截点击）
    const insertItem = page.getByTitle('插入代码沙箱 (Code Sandbox)');
    const canvasItem = page.getByTitle('清空白板 (Clear Board)');
    await expect(insertItem).toBeHidden();
    await expect(canvasItem).toBeHidden();

    // 3) 「更多」分组菜单可达
    await page.getByTestId('teacher-header-more').click();
    await expect(page.getByTestId('teacher-header-more-menu')).toBeVisible();
    await expect(page.getByRole('button', { name: '返回门户', exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'il67i4-02-header-more-menu.png') });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('teacher-header-more-menu')).toBeHidden();

    // 4) 控制页：三档预设 + 逐项「常驻 / 启用」
    await page.getByTestId('teacher-whiteboard-tools').click();
    await page.getByTestId('teacher-whiteboard-panels').click();
    await page.getByRole('button', { name: '控制', exact: true }).click();
    await expect(page.getByTestId('classroom-toolbar-control-page')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('classroom-toolbar-preset-minimal')).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: path.join(SHOT_DIR, 'il67i4-03-control-presets.png') });

    // 5) 切到专业档：顶栏恢复平铺入口（课节切换 / 返回门户）
    await page.getByTestId('classroom-toolbar-preset-pro').click();
    await page.getByTestId('teacher-whiteboard-panels').click();
    await page.getByRole('button', { name: '演示白板', exact: true }).click();
    await expect(page.locator('#live-classroom-back-to-portal')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#live-classroom-lesson-select')).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'il67i4-04-header-pro.png') });

    // 6) 回到极简档，展开白板工具栏「插入」「画布」二级分组
    await page.getByTestId('teacher-whiteboard-panels').click();
    await page.getByRole('button', { name: '控制', exact: true }).click();
    await page.getByTestId('classroom-toolbar-preset-minimal').click();
    await page.getByTestId('teacher-whiteboard-panels').click();
    await page.getByRole('button', { name: '演示白板', exact: true }).click();

    await page.getByTitle('插入教学组件').click();
    await expect(insertItem).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'il67i4-05-whiteboard-insert-group.png') });
    await page.keyboard.press('Escape');
    await expect(insertItem).toBeHidden();

    await page.getByTitle('画布布局与清空').click();
    await expect(canvasItem).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'il67i4-06-whiteboard-canvas-group.png') });
    await page.keyboard.press('Escape');
    await expect(canvasItem).toBeHidden();
  });
});
