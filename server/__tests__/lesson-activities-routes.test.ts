/**
 * Issue IKVO15 · P0 学案式课时包路由集成测试。
 * 用微型 Express + kernelContainer + client_sessions 模拟真实服务。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { randomUUID } from 'crypto';
import { registerLessonActivitiesRoutes } from '../../server/routes/lesson-activities.js';
import { assessmentService } from '../services/assessment-service.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { flushClassroomProgressEvents } from '../classroom-events.js';

type TestRow = { id: string; [key: string]: unknown };
type XueanResponse = {
  lessonId: string;
  blocks: TestRow[];
  activities: TestRow[];
  progressByActivity: Record<string, TestRow>;
};
type ProgressPanelResponse = {
  totalStudents: number;
  activities: {
    id: string;
    students: TestRow[];
    summary: { total: number; done: number; pending: number; demoCount?: number };
    /** Issue IL1BEQ：讨论活动留言数（主帖 + 回复）。 */
    discussionCount?: number;
  }[];
};

function rid(prefix: string) {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

async function fetchJson<T = TestRow>(url: string, options?: RequestInit) {
  const r = await fetch(url, options);
  const text = await r.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: r.status, body: body as T };
}

describe('学案式课时包路由 (IKVO15 · P0)', () => {
  let app: express.Express;
  let server: Server;
  let baseUrl: string;

  const db = kernelContainer.db;
  let teacherId: string;
  let teacherToken: string;
  let teacherCookie: Record<string, string>;
  let studentId: string;
  let studentToken: string;
  let studentCookie: Record<string, string>;
  let lessonId: string;
  let classId: string;
  let quizAssessmentId: string;
  let emptyAssessmentId: string;
  let otherTeacherId: string;
  let otherTeacherToken: string;
  let otherTeacherCookie: Record<string, string>;

  beforeAll(async () => {
    const now = Date.now();
    const expiresAt = now + 60 * 60 * 1000;

    // 用户
    teacherId = rid('teach');
    teacherToken = rid('tok_t');
    studentId = rid('stu');
    studentToken = rid('tok_s');
    classId = rid('cls');
    lessonId = rid('les');
    teacherCookie = { Cookie: `edu_os_token=${teacherToken}` };
    studentCookie = { Cookie: `edu_os_token=${studentToken}` };

    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(teacherId, `teacher_${teacherId.slice(-6)}`, 'hash', 'teacher', '测试教师', now);
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(studentId, `student_${studentId.slice(-6)}`, 'hash', 'student', '测试学生', now);
    db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(teacherToken, JSON.stringify({ userId: teacherId, role: 'teacher', username: 't' }), now, expiresAt);
    db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(
      studentToken,
      JSON.stringify({ userId: studentId, role: 'student', username: 's', studentId }),
      now,
      expiresAt,
    );

    // 班级 + 课时 + 排课（让进度面板能找到学生）
    db.prepare(
      'INSERT OR REPLACE INTO classes (id, name, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(classId, '测试班', '1234', teacherId, now);
    db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      studentId,
      now,
    );
    db.prepare(
      'INSERT INTO lessons (id, title, content, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(lessonId, '学案测试课时', 'content', teacherId, now, now);
    db.prepare(
      'INSERT OR REPLACE INTO schedules (id, class_id, lesson_id, scheduled_date, time_slot, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(rid('sch'), classId, lessonId, '2026-11-16', 'period1', now);

    // 用于「引用试卷」活动的试卷与越权教师
    otherTeacherId = rid('teach2');
    otherTeacherToken = rid('tok_t2');
    otherTeacherCookie = { Cookie: `edu_os_token=${otherTeacherToken}` };
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(otherTeacherId, `teacher_${otherTeacherId.slice(-6)}`, 'hash', 'teacher', '其他教师', now);
    db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(
      otherTeacherToken,
      JSON.stringify({ userId: otherTeacherId, role: 'teacher', username: 't2' }),
      now,
      expiresAt,
    );

    const created = assessmentService.createAssessment({
      ownerId: teacherId,
      kind: 'quiz',
      title: '随堂小测',
    });
    quizAssessmentId = created.id;
    assessmentService.replaceItems(quizAssessmentId, teacherId, [
      {
        type: 'single_choice',
        stem: '1 + 1 = ?',
        config: { options: ['1', '2', '3'] },
        answerKey: { index: 1 },
        maxScore: 5,
      },
    ]);
    emptyAssessmentId = assessmentService.createAssessment({
      ownerId: teacherId,
      kind: 'quiz',
      title: '空试卷',
    }).id;

    app = express();
    app.use(express.json());
    registerLessonActivitiesRoutes({ app } as Parameters<typeof registerLessonActivitiesRoutes>[0]);
    app.all('/api/*', (_req, res) => res.status(404).json({ error: 'not found' }));

    await new Promise<void>((resolve) => {
      server = createServer(app).listen(0, () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    db.prepare('DELETE FROM lesson_activities WHERE lesson_id = ?').run(lessonId);
    db.prepare('DELETE FROM lesson_activity_blocks WHERE lesson_id = ?').run(lessonId);
    db.prepare(
      'DELETE FROM activity_progress WHERE activity_id IN (SELECT id FROM lesson_activities WHERE lesson_id = ?)',
    ).run(lessonId);
    db.prepare('DELETE FROM schedules WHERE lesson_id = ?').run(lessonId);
    db.prepare('DELETE FROM lessons WHERE id = ?').run(lessonId);
    db.prepare('DELETE FROM class_students WHERE class_id = ?').run(classId);
    db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
    db.prepare(
      'DELETE FROM assessment_attempts WHERE assignment_id IN (SELECT id FROM assessment_assignments WHERE lesson_id = ?)',
    ).run(lessonId);
    db.prepare('DELETE FROM assessment_assignments WHERE lesson_id = ?').run(lessonId);
    db.prepare('DELETE FROM assessment_items WHERE assessment_id IN (?, ?)').run(quizAssessmentId, emptyAssessmentId);
    db.prepare('DELETE FROM assessments WHERE id IN (?, ?)').run(quizAssessmentId, emptyAssessmentId);
    db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?)').run(teacherToken, studentToken, otherTeacherToken);
    db.prepare('DELETE FROM users WHERE id IN (?, ?, ?)').run(teacherId, studentId, otherTeacherId);
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  // ── 活动 CRUD ──────────────────────────────────────────────────────
  describe('活动 CRUD', () => {
    it('教师新增活动成功', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'reading', title: '读课文', config: { page: 5 }, required: true }),
      });
      expect(res.status).toBe(201);
      expect(res.body.id).toBeTruthy();
      expect(res.body.lesson_id).toBe(lessonId);
      expect(res.body.order_index).toBe(0);
      expect(res.body.type).toBe('reading');
    });

    let activityId: string;
    it('教师再新增一个活动，order_index 自动 +1', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'submission', title: '提交作品', submissionType: 'file' }),
      });
      expect(res.status).toBe(201);
      activityId = res.body.id;
      expect(res.body.order_index).toBe(1);
    });

    it('教师更新活动', async () => {
      const res = await fetchJson(`${baseUrl}/api/activities/${activityId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ title: '提交最终作品', dueAt: 9999 }),
      });
      expect(res.status).toBe(200);
      expect(res.body.title).toBe('提交最终作品');
      expect(res.body.due_at).toBe(9999);
    });

    it('旧路径 307 到 /api/lesson-activities/:id，新路径 200', async () => {
      const legacy = await fetch(`${baseUrl}/api/activities/${activityId}`, {
        method: 'PUT',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ title: '旧路径别名' }),
      });
      expect(legacy.status).toBe(307);
      expect(legacy.headers.get('location')).toBe(`/api/lesson-activities/${activityId}`);

      const canonical = await fetchJson(`${baseUrl}/api/lesson-activities/${activityId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ title: '新路径' }),
      });
      expect(canonical.status).toBe(200);
      expect(canonical.body.title).toBe('新路径');
    });

    it('批量重排', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      expect(list.status).toBe(200);
      const ids = list.body.map((a) => a.id);
      const reversed = [...ids].reverse();
      const res = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ ids: reversed }),
      });
      expect(res.status).toBe(200);
      expect(res.body.map((r) => r.id)).toEqual(reversed);
    });

    it('非法 type 被拒', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'bogus', title: 'X' }),
      });
      expect(res.status).toBe(400);
    });
  });

  // ── 内容字段格式标记与字符上限 ──────────────────────────────────────
  describe('内容字段格式标记（__fieldFormat）', () => {
    it('超过 20000 字符的内容字段被拒绝', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'reading', title: '超长阅读', config: { content: 'a'.repeat(20001) } }),
      });
      expect(res.status).toBe(400);
      expect(String(res.body.error)).toContain('20000');
    });

    it('markdown 标记随活动保存并在读取时回显', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({
          type: 'reading',
          title: 'Markdown 阅读',
          config: { content: '## 小节', __fieldFormat: { content: 'markdown' } },
        }),
      });
      expect(res.status).toBe(201);
      const config = JSON.parse(String(res.body.config_json)) as Record<string, unknown>;
      expect(config.__fieldFormat).toEqual({ content: 'markdown' });

      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const saved = list.body.find((item) => item.id === res.body.id);
      expect(JSON.parse(String(saved?.config_json)).__fieldFormat).toEqual({ content: 'markdown' });
    });

    it('非法标记被归一化：未知键、非 markdown 值、非白名单字段一律丢弃', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({
          type: 'discussion',
          title: '讨论格式归一',
          config: {
            prompt: '话题',
            __fieldFormat: { prompt: 'rich', content: 'markdown', extra: 'markdown' },
          },
        }),
      });
      expect(res.status).toBe(201);
      const config = JSON.parse(String(res.body.config_json)) as Record<string, unknown>;
      // discussion 只认 prompt，且 'rich' 非法 → 整张格式表被删除
      expect(config.__fieldFormat).toBeUndefined();
      expect(config.prompt).toBe('话题');
    });
  });

  // ── 学案活动类型目录 ───────────────────────────────────────────────
  describe('学案活动类型目录', () => {
    it('教师可读取内置活动类型', async () => {
      const res = await fetchJson<Array<{ id: string; label: string; source: string }>>(
        `${baseUrl}/api/xuean/activity-types`,
        { headers: teacherCookie },
      );
      expect(res.status).toBe(200);
      expect(res.body.find((item) => item.id === 'reading')?.source).toBe('builtin');
      expect(res.body.some((item) => item.id === 'quiz')).toBe(true);
    });

    it('教师可读取内容字段能力清单', async () => {
      const res = await fetchJson<Array<{ fieldId: string; maxLength: number; supportsFormat: boolean }>>(
        `${baseUrl}/api/xuean/editor-fields`,
        { headers: teacherCookie },
      );
      expect(res.status).toBe(200);
      expect(res.body.map((field) => field.fieldId)).toEqual([
        'reading.content',
        'submission.instructions',
        'survey.description',
        'form.description',
        'discussion.prompt',
      ]);
      expect(res.body.every((field) => field.maxLength === 20000 && field.supportsFormat)).toBe(true);
    });

    it('学生不能读取内容字段能力清单', async () => {
      const res = await fetchJson(`${baseUrl}/api/xuean/editor-fields`, { headers: studentCookie });
      expect(res.status).toBe(403);
    });
  });

  // ── 学案首页块 ─────────────────────────────────────────────────────
  describe('学案首页 blocks', () => {
    it('教师新增 learning_goals 块', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/blocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ blockType: 'learning_goals', content: { goals: ['G1'] } }),
      });
      expect(res.status).toBe(201);
      expect(res.body.block_type).toBe('learning_goals');
    });

    it('新增 free_html 块', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/blocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ blockType: 'free_html', content: '<p>自由内容</p>' }),
      });
      expect(res.status).toBe(201);
      expect(res.body.order_index).toBe(1);
    });

    it('学生可读', async () => {
      const res = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/blocks`, { headers: studentCookie });
      expect(res.status).toBe(200);
      expect(res.body.length).toBe(2);
    });

    it('互动课件块只接受内容源描述并规范化落库', async () => {
      const res = await fetchJson<TestRow>(`${baseUrl}/api/lessons/${lessonId}/blocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({
          blockType: 'interactive_courseware',
          content: { coursewareUuid: ' cw_demo ', title: ' 分数演示 ', script: '<script>alert(1)</script>' },
        }),
      });
      expect(res.status).toBe(201);
      expect(JSON.parse(String(res.body.content_json))).toEqual({
        coursewareUuid: 'cw_demo',
        resourceId: null,
        title: '分数演示',
      });
      await fetch(`${baseUrl}/api/blocks/${res.body.id}`, { method: 'DELETE', headers: teacherCookie });
    });

    it('互动课件块缺少内容源时拒绝', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/blocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ blockType: 'interactive_courseware', content: { title: '空' } }),
      });
      expect(res.status).toBe(400);
    });

    it('学案首页块只保留简介与上传背景图', async () => {
      const res = await fetchJson<TestRow>(`${baseUrl}/api/lessons/${lessonId}/blocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({
          blockType: 'xuean_home',
          content: { intro: ' 本节课简介 ', backgroundImage: '/api/files/cover-1', extra: 'ignored' },
        }),
      });
      expect(res.status).toBe(201);
      expect(JSON.parse(String(res.body.content_json))).toEqual({
        intro: '本节课简介',
        backgroundImage: '/api/files/cover-1',
      });
      await fetch(`${baseUrl}/api/blocks/${res.body.id}`, { method: 'DELETE', headers: teacherCookie });

      const rejected = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/blocks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ blockType: 'xuean_home', content: { backgroundImage: 'javascript:alert(1)' } }),
      });
      expect(rejected.status).toBe(400);
    });

    it('教师可批量重排首页块，未知 id 被拒绝', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/blocks`, { headers: teacherCookie });
      const ids = list.body.map((row) => String(row.id)).reverse();
      const reordered = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/blocks/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ ids }),
      });
      expect(reordered.status).toBe(200);
      expect(reordered.body.map((row) => row.id)).toEqual(ids);

      const rejected = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/blocks/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ ids: ['not-a-block'] }),
      });
      expect(rejected.status).toBe(400);
    });
  });

  // ── 学生学案聚合 ───────────────────────────────────────────────────
  describe('学生学案聚合 + 进度上报', () => {
    it('学生能读到学案聚合', async () => {
      const res = await fetchJson<XueanResponse>(`${baseUrl}/api/lessons/${lessonId}/xuean`, {
        headers: studentCookie,
      });
      expect(res.status).toBe(200);
      expect(res.body.lessonId).toBe(lessonId);
      expect(res.body.blocks.length).toBeGreaterThan(0);
      expect(res.body.activities.length).toBeGreaterThan(0);
      expect(res.body.progressByActivity).toBeTruthy();
    });

    it('学生自报进度', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const first = list.body[0];
      const res = await fetchJson(`${baseUrl}/api/activities/${first.id}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...studentCookie },
        body: JSON.stringify({ status: 'in_progress', progressPercent: 50 }),
      });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('in_progress');
      expect(res.body.progress_percent).toBe(50);
      expect(res.body.verified).toBe(0);
    });

    it('学生提交作业内容写入 submission_json', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const first = list.body[0];
      const res = await fetchJson(`${baseUrl}/api/activities/${first.id}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...studentCookie },
        body: JSON.stringify({ status: 'submitted', submission: { type: 'text', content: '我完成了第一章阅读' } }),
      });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('submitted');
      expect(res.body.submission_json).toBeTruthy();
      const parsed = JSON.parse(res.body.submission_json as string);
      expect(parsed.content).toBe('我完成了第一章阅读');
      expect(parsed.type).toBe('text');
    });

    it('学生提交 string 类型也能写入 submission_json', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const second = list.body[1] ?? list.body[0];
      const res = await fetchJson(`${baseUrl}/api/activities/${second.id}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...studentCookie },
        body: JSON.stringify({ status: 'submitted', submission: '纯文本提交内容' }),
      });
      expect(res.status).toBe(200);
      expect(res.body.submission_json).toBeTruthy();
      const parsed = JSON.parse(res.body.submission_json as string);
      expect(parsed).toBe('纯文本提交内容');
    });

    it('学生不能写别人的进度', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const first = list.body[0];
      const res = await fetchJson(`${baseUrl}/api/activities/${first.id}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...studentCookie },
        body: JSON.stringify({ studentId: 'totally_other', status: 'submitted' }),
      });
      expect(res.status).toBe(403);
    });

    it('学生不能自报 graded 状态', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const first = list.body[0];
      const res = await fetchJson(`${baseUrl}/api/activities/${first.id}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...studentCookie },
        body: JSON.stringify({ status: 'graded' }),
      });
      expect(res.status).toBe(403);

      const aggregated = await fetchJson<XueanResponse>(`${baseUrl}/api/lessons/${lessonId}/xuean`, {
        headers: studentCookie,
      });
      expect(aggregated.body.progressByActivity[first.id].status).not.toBe('graded');
    });

    it('教师仍可写 graded 状态', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const first = list.body[0];
      const res = await fetchJson(`${baseUrl}/api/activities/${first.id}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ studentId, status: 'graded' }),
      });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('graded');
    });
  });

  // ── 教师批阅 + 进度面板 ────────────────────────────────────────────
  describe('教师批阅 + 进度面板', () => {
    it('教师批阅置 verified=1', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const first = list.body[0];
      const publishSpy = vi.spyOn(kernelContainer.eventBus, 'publish');
      const res = await fetchJson(`${baseUrl}/api/activities/${first.id}/progress/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ studentId, status: 'graded', score: 95 }),
      });
      expect(res.status).toBe(200);
      expect(res.body.verified).toBe(1);
      expect(res.body.status).toBe('graded');
      expect(res.body.score).toBe(95);

      const completed = publishSpy.mock.calls
        .map(([event]) => event as any)
        .filter((event) => event.type === 'activity.completed');
      expect(
        completed.some(
          (event) => event.payload.source === 'lesson-activity' && event.payload.activityId === `xuean:${first.id}`,
        ),
      ).toBe(true);
      publishSpy.mockRestore();
    });

    it('进度面板聚合到活动 × 学生', async () => {
      const res = await fetchJson<ProgressPanelResponse>(`${baseUrl}/api/lessons/${lessonId}/activity-progress`, {
        headers: teacherCookie,
      });
      expect(res.status).toBe(200);
      expect(res.body.activities.length).toBeGreaterThan(0);
      const first = res.body.activities[0];
      expect(first.students.length).toBe(res.body.totalStudents);
      expect(first.summary.total).toBe(first.students.length);
    });

    it('学生不能访问教师进度面板', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activity-progress`, { headers: studentCookie });
      expect([401, 403]).toContain(res.status);
    });

    it('演示学情被标记为 is_demo 且不计入真实完成数（Issue IL0PCW）', async () => {
      const list = await fetchJson<TestRow[]>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        headers: teacherCookie,
      });
      const activityId = list.body[0].id;
      const readPanel = async () =>
        (
          await fetchJson<ProgressPanelResponse>(`${baseUrl}/api/lessons/${lessonId}/activity-progress`, {
            headers: teacherCookie,
          })
        ).body;

      const before = await readPanel();
      const beforeActivity = before.activities.find((a) => a.id === activityId)!;

      const demoStudentId = rid('demo-stu');
      const now = Date.now();
      db.prepare(
        'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(demoStudentId, `demo_stu_${demoStudentId.slice(-6)}`, 'hash', 'student', '演示学生', now);
      db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
        classId,
        demoStudentId,
        now,
      );
      db.prepare(
        `INSERT OR REPLACE INTO activity_progress
          (activity_id, student_id, status, progress_percent, verified, score, submission_json, graded_at, last_activity_at)
         VALUES (?, ?, 'graded', 100, 1, 90, ?, ?, ?)`,
      ).run(activityId, demoStudentId, JSON.stringify({ demo: true }), now, now);
      db.prepare('INSERT OR REPLACE INTO demo_data_registry (entity_type, entity_id, created_at) VALUES (?, ?, ?)').run(
        'activity_progress',
        `${activityId}::${demoStudentId}`,
        now,
      );

      try {
        const after = await readPanel();
        const afterActivity = after.activities.find((a) => a.id === activityId)!;
        const demoRow = afterActivity.students.find((s) => s.student_id === demoStudentId)!;
        expect(demoRow.is_demo).toBe(true);
        // 原始演示值保留以便识别，但完成数不被虚抬。
        expect(demoRow.status).toBe('graded');
        expect(demoRow.score).toBe(90);
        expect(afterActivity.summary.demoCount).toBe(1);
        expect(afterActivity.summary.done).toBe(beforeActivity.summary.done);
      } finally {
        db.prepare('DELETE FROM activity_progress WHERE activity_id = ? AND student_id = ?').run(
          activityId,
          demoStudentId,
        );
        db.prepare('DELETE FROM demo_data_registry WHERE entity_type = ? AND entity_id = ?').run(
          'activity_progress',
          `${activityId}::${demoStudentId}`,
        );
        db.prepare('DELETE FROM class_students WHERE class_id = ? AND student_id = ?').run(classId, demoStudentId);
        db.prepare('DELETE FROM users WHERE id = ?').run(demoStudentId);
      }
    });
  });

  // ── 试题活动（引用现有试卷）──────────────────────────────────────────
  describe('试题活动', () => {
    let firstAssignmentId = '';

    it('返回课时关联班级', async () => {
      const res = await fetchJson<Array<{ id: string; name: string }>>(
        `${baseUrl}/api/lessons/${lessonId}/linked-classes`,
        { headers: teacherCookie },
      );
      expect(res.status).toBe(200);
      expect(res.body.some((row) => row.id === classId)).toBe(true);
    });

    it('引用试卷创建活动并发布 assignment', async () => {
      const res = await fetchJson<{
        success: boolean;
        activity: TestRow;
        assignment: { id: string; assessmentId: string };
        reused: boolean;
      }>(`${baseUrl}/api/lessons/${lessonId}/activities/assessment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ assessmentId: quizAssessmentId, classId, title: '随堂小测' }),
      });

      expect(res.status).toBe(201);
      expect(res.body.reused).toBe(false);
      expect(res.body.activity.type).toBe('quiz');
      expect(res.body.assignment.assessmentId).toBe(quizAssessmentId);
      const config = JSON.parse(String(res.body.activity.config_json));
      expect(config).toMatchObject({
        assessmentId: quizAssessmentId,
        classId,
        assignmentId: res.body.assignment.id,
      });
      firstAssignmentId = res.body.assignment.id;
    });

    it('相同 assessment + class 再次绑定复用 open assignment', async () => {
      const res = await fetchJson<{ assignment: { id: string }; reused: boolean }>(
        `${baseUrl}/api/lessons/${lessonId}/activities/assessment`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...teacherCookie },
          body: JSON.stringify({ assessmentId: quizAssessmentId, classId }),
        },
      );
      expect(res.status).toBe(201);
      expect(res.body.reused).toBe(true);
      expect(res.body.assignment.id).toBe(firstAssignmentId);
    });

    it('班级不属于该课时时返回 400', async () => {
      const otherClassId = rid('cls_other');
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities/assessment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ assessmentId: quizAssessmentId, classId: otherClassId }),
      });
      expect(res.status).toBe(400);
    });

    it('没有题目的试卷不能发布', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities/assessment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ assessmentId: emptyAssessmentId, classId }),
      });
      expect(res.status).toBe(409);
    });

    it('其他教师不能引用非本人试卷', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities/assessment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...otherTeacherCookie },
        body: JSON.stringify({ assessmentId: quizAssessmentId, classId }),
      });
      expect([403, 404]).toContain(res.status);
    });
  });

  // ── P1：进度事件（教师端免轮询刷新 / 学生端催办角标的服务端一侧）─────────
  describe('进度事件发布（P1）', () => {
    /** 事件信封字段见 docs/architecture/progress-plugin-extension-contract.md §4.2 */
    type ActivityProgressEvent = {
      lessonId: string;
      classId?: string | null;
      studentId: string;
      kind: string;
      subjectId: string;
      dedupeKey: string;
      status: string;
      progressPercent: number;
      verified: boolean;
      actorRole: string;
      revision: number;
      occurredAt: number;
    };
    type ActivityNudgedEvent = {
      lessonId: string;
      activityId: string;
      studentId: string;
      nudgeCount: number;
    };

    /**
     * 进度事件走 1 秒窗口合并（契约 §4.5），上一个用例调度出去的事件会在
     * 下一个用例的等待窗口里落地，造成「多收到一条」的串扰。每个用例开始前
     * 先把上一轮的待发事件落掉（此时旧订阅已退订，不会污染断言）。
     */
    beforeEach(() => {
      flushClassroomProgressEvents();
    });

    /** 事件是 detached 发布的，HTTP 响应可能先返回：轮询等到或超时。 */
    const waitForEvents = async (events: unknown[], timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return events;
    };

    const createActivity = async (title: string): Promise<string> => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'reading', title }),
      });
      expect(res.status).toBe(201);
      return String(res.body.id);
    };

    it('学生自报进度后发布 activity.progress_updated，字段符合统一信封', async () => {
      const activityId = await createActivity('事件测试活动');
      const events: ActivityProgressEvent[] = [];
      const off = kernelContainer.eventBus.subscribe(
        'activity.progress_updated',
        (event) => {
          events.push(event.payload as unknown as ActivityProgressEvent);
        },
        'test.progress-events',
      );
      try {
        const res = await fetchJson(`${baseUrl}/api/lesson-activities/${activityId}/progress`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...studentCookie },
          body: JSON.stringify({ status: 'submitted', progressPercent: 120 }),
        });
        expect(res.status).toBe(200);

        await waitForEvents(events);
        expect(events).toHaveLength(1);
        const payload = events[0];
        expect(payload.lessonId).toBe(lessonId);
        expect(payload.classId).toBe(classId);
        expect(payload.studentId).toBe(studentId);
        expect(payload.kind).toBe('activity');
        expect(payload.subjectId).toBe(`xuean:${activityId}`);
        expect(payload.dedupeKey).toBe(`${lessonId}:${studentId}:activity:xuean:${activityId}`);
        expect(payload.status).toBe('submitted');
        // 越界进度被服务端钳制后再进事件
        expect(payload.progressPercent).toBe(100);
        expect(payload.verified).toBe(false);
        expect(payload.actorRole).toBe('student');
        expect(typeof payload.revision).toBe('number');
        expect(typeof payload.occurredAt).toBe('number');
      } finally {
        off();
      }
    });

    it('教师催办后发布 activity.nudged，携带累计催办次数', async () => {
      const activityId = await createActivity('催办事件活动');
      const events: ActivityNudgedEvent[] = [];
      const off = kernelContainer.eventBus.subscribe(
        'activity.nudged',
        (event) => {
          events.push(event.payload as unknown as ActivityNudgedEvent);
        },
        'test.nudge-events',
      );
      try {
        const res = await fetchJson(`${baseUrl}/api/lesson-activities/${activityId}/nudge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...teacherCookie },
          body: JSON.stringify({ studentId }),
        });
        expect(res.status).toBe(200);

        await waitForEvents(events);
        expect(events).toHaveLength(1);
        const payload = events[0];
        expect(payload.lessonId).toBe(lessonId);
        expect(payload.activityId).toBe(`xuean:${activityId}`);
        expect(payload.studentId).toBe(studentId);
        expect(payload.nudgeCount).toBe(1);
      } finally {
        off();
      }
    });
  });

  describe('讨论留言事件 (IL1BEQ)', () => {
    type DiscussionChangedEvent = {
      lessonId: string;
      activityId: string;
      discussionId: string;
      parentId: string | null;
      authorId: string;
      change: 'posted' | 'deleted';
      removedCount?: number;
    };

    /** 事件是 detached 发布的，HTTP 响应可能先返回：轮询等到或超时。 */
    const waitForEvents = async (events: unknown[], timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return events;
    };

    const createDiscussionActivity = async (): Promise<string> => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'discussion', title: '课堂讨论（事件测试）' }),
      });
      expect(res.status).toBe(201);
      return String(res.body.id);
    };

    const panelDiscussionCount = async (activityId: string): Promise<number | undefined> => {
      const res = await fetchJson<ProgressPanelResponse>(`${baseUrl}/api/lessons/${lessonId}/activity-progress`, {
        headers: teacherCookie,
      });
      expect(res.status).toBe(200);
      return res.body.activities.find((a) => a.id === activityId)?.discussionCount;
    };

    it('学生发帖后发布 lesson.discussion_changed，进度面板同步透出留言数', async () => {
      const activityId = await createDiscussionActivity();
      const events: DiscussionChangedEvent[] = [];
      const off = kernelContainer.eventBus.subscribe(
        'lesson.discussion_changed',
        (event) => {
          events.push(event.payload as unknown as DiscussionChangedEvent);
        },
        'test.discussion-events',
      );
      try {
        const res = await fetchJson(`${baseUrl}/api/lesson-activities/${activityId}/discussions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...studentCookie },
          body: JSON.stringify({ content: '我觉得这个方案可行' }),
        });
        expect(res.status).toBe(200);

        await waitForEvents(events);
        expect(events).toHaveLength(1);
        const payload = events[0];
        expect(payload.lessonId).toBe(lessonId);
        expect(payload.activityId).toBe(activityId);
        expect(payload.discussionId).toBe(String(res.body.id));
        expect(payload.change).toBe('posted');
        expect(payload.authorId).toBe(studentId);
        expect(payload.parentId).toBeNull();

        expect(await panelDiscussionCount(activityId)).toBe(1);
      } finally {
        off();
      }
    });

    it('作者删帖后发布 lesson.discussion_changed（deleted），带被移除的楼中楼条数', async () => {
      const activityId = await createDiscussionActivity();
      const created = await fetchJson(`${baseUrl}/api/lesson-activities/${activityId}/discussions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...studentCookie },
        body: JSON.stringify({ content: '主帖' }),
      });
      const reply = await fetchJson(`${baseUrl}/api/lesson-activities/${activityId}/discussions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ content: '教师回复', parentId: String(created.body.id) }),
      });
      expect(reply.status).toBe(200);
      expect(await panelDiscussionCount(activityId)).toBe(2);

      const events: DiscussionChangedEvent[] = [];
      const off = kernelContainer.eventBus.subscribe(
        'lesson.discussion_changed',
        (event) => {
          events.push(event.payload as unknown as DiscussionChangedEvent);
        },
        'test.discussion-delete-events',
      );
      try {
        const res = await fetchJson(`${baseUrl}/api/discussions/${String(created.body.id)}`, {
          method: 'DELETE',
          headers: studentCookie,
        });
        expect(res.status).toBe(200);

        await waitForEvents(events);
        expect(events).toHaveLength(1);
        expect(events[0].change).toBe('deleted');
        expect(events[0].discussionId).toBe(String(created.body.id));
        // 主帖 + 一条回复 = 2 条被一并移除
        expect(events[0].removedCount).toBe(2);

        expect(await panelDiscussionCount(activityId)).toBe(0);
      } finally {
        off();
      }
    });
  });

  describe('活动归属教学环节 (IL14JX)', () => {
    beforeAll(() => {
      db.prepare('UPDATE lessons SET timeline = ? WHERE id = ?').run(
        JSON.stringify([
          { id: 'seg-preview', title: '预习', type: 'xuean:preview' },
          { id: 'seg-drill', title: '练习', type: 'xuean:drill' },
        ]),
        lessonId,
      );
    });

    it('新增活动接受属于本课时 timeline 的 segmentId', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'reading', title: '归属预习的活动', segmentId: 'seg-preview' }),
      });
      expect(res.status).toBe(201);
      expect(res.body.segment_id).toBe('seg-preview');
    });

    it('拒绝不属于本课时 timeline 的 segmentId', async () => {
      const res = await fetchJson(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'reading', title: '非法归属', segmentId: 'seg-not-exist' }),
      });
      expect(res.status).toBe(400);
    });

    it('更新活动可改写归属，未传 segmentId 时保留原归属', async () => {
      const created = await fetchJson<{ id: string }>(`${baseUrl}/api/lessons/${lessonId}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ type: 'quiz', title: '归属练习', segmentId: 'seg-drill' }),
      });
      expect(created.status).toBe(201);
      const id = created.body.id;

      const kept = await fetchJson(`${baseUrl}/api/lesson-activities/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ title: '改名但保留归属' }),
      });
      expect(kept.status).toBe(200);
      expect(kept.body.segment_id).toBe('seg-drill');

      const moved = await fetchJson(`${baseUrl}/api/lesson-activities/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...teacherCookie },
        body: JSON.stringify({ segmentId: 'seg-preview' }),
      });
      expect(moved.status).toBe(200);
      expect(moved.body.segment_id).toBe('seg-preview');
    });
  });

  describe('活动级开放状态覆盖环节级（IL19AR）', () => {
    const actOpen = rid('act_open');
    const actFollow = rid('act_follow');
    const actClosed = rid('act_closed');
    const sessionId = rid('cs');

    const setOpenState = (segments: Record<string, string>, activities: Record<string, string>) => {
      db.prepare(
        `INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, settings_json, created_at)
         VALUES (?, ?, ?, ?, 'IN_CLASS_TEACHING', ?, ?)
         ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, created_at = excluded.created_at`,
      ).run(
        sessionId,
        lessonId,
        classId,
        teacherId,
        JSON.stringify({ viewState: { openState: { segments, activities } } }),
        Date.now(),
      );
    };

    beforeAll(() => {
      const now = Date.now();
      for (const [id, title, segmentId] of [
        [actOpen, '环节暂停但允许进入', 'seg-preview'],
        [actFollow, '环节暂停但跟随课堂', 'seg-preview'],
        [actClosed, '环节允许但暂停进入', 'seg-preview'],
      ]) {
        db.prepare(
          `INSERT OR REPLACE INTO lesson_activities
            (id, lesson_id, order_index, type, title, config_json, segment_id, required, visible, created_at, updated_at)
           VALUES (?, ?, 0, 'reading', ?, NULL, ?, 0, 1, ?, ?)`,
        ).run(id, lessonId, title, segmentId, now, now);
      }
    });

    afterAll(() => {
      db.prepare('DELETE FROM lesson_activities WHERE id IN (?, ?, ?)').run(actOpen, actFollow, actClosed);
      db.prepare('DELETE FROM classroom_sessions WHERE id = ?').run(sessionId);
    });

    it('环节暂停时只暴露活动级允许进入的活动', async () => {
      setOpenState({ 'seg-preview': 'closed' }, { [actOpen]: 'open', [actClosed]: 'closed' });
      const res = await fetchJson<XueanResponse>(`${baseUrl}/api/lessons/${lessonId}/xuean`, {
        headers: studentCookie,
      });
      expect(res.status).toBe(200);
      const ids = res.body.activities.map((activity) => activity.id);
      expect(ids).toContain(actOpen);
      expect(ids).not.toContain(actFollow);
      expect(ids).not.toContain(actClosed);
    });

    it('环节允许时活动级暂停仍拦截，跟随活动继承环节状态', async () => {
      setOpenState({ 'seg-preview': 'open' }, { [actOpen]: 'open', [actClosed]: 'closed' });
      const res = await fetchJson<XueanResponse>(`${baseUrl}/api/lessons/${lessonId}/xuean`, {
        headers: studentCookie,
      });
      const ids = res.body.activities.map((activity) => activity.id);
      expect(ids).toContain(actOpen);
      expect(ids).toContain(actFollow);
      expect(ids).not.toContain(actClosed);
    });

    it('未显式归属的活动按类型推断环节，规则覆盖其它环节类型', async () => {
      const inferred = rid('act_infer');
      const now = Date.now();
      db.prepare(
        `INSERT OR REPLACE INTO lesson_activities
          (id, lesson_id, order_index, type, title, config_json, segment_id, required, visible, created_at, updated_at)
         VALUES (?, ?, 0, 'quiz', ?, NULL, NULL, 0, 1, ?, ?)`,
      ).run(inferred, lessonId, '按类型推断归属练习环节', now, now);

      try {
        // quiz → xuean:drill → seg-drill；follow 继承环节允许状态。
        setOpenState({ 'seg-drill': 'open' }, { [actClosed]: 'closed' });
        const allowed = await fetchJson<XueanResponse>(`${baseUrl}/api/lessons/${lessonId}/xuean`, {
          headers: studentCookie,
        });
        expect(allowed.body.activities.map((activity) => activity.id)).toContain(inferred);

        setOpenState({ 'seg-drill': 'closed' }, {});
        const denied = await fetchJson<XueanResponse>(`${baseUrl}/api/lessons/${lessonId}/xuean`, {
          headers: studentCookie,
        });
        expect(denied.body.activities.map((activity) => activity.id)).not.toContain(inferred);
      } finally {
        db.prepare('DELETE FROM lesson_activities WHERE id = ?').run(inferred);
      }
    });
  });
});
