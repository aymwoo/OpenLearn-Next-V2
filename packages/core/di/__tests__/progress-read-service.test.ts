import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProgressReadAccessError, ProgressReadService } from '../progress-read-service.js';
import { runWithLessonViewer } from '../lesson-viewer.js';

function createDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE lessons (id TEXT PRIMARY KEY, title TEXT, timeline TEXT, creator_id TEXT);
    CREATE TABLE classes (id TEXT PRIMARY KEY, owner_user_id TEXT);
    CREATE TABLE class_students (class_id TEXT, student_id TEXT);
    CREATE TABLE schedules (id TEXT PRIMARY KEY, lesson_id TEXT, class_id TEXT);
    CREATE TABLE assignments (id TEXT PRIMARY KEY, lesson_id TEXT, class_id TEXT);
    CREATE TABLE classroom_sessions (id TEXT PRIMARY KEY, lesson_id TEXT, class_id TEXT);
    CREATE TABLE student_lesson_progress (
      student_id TEXT,
      lesson_id TEXT,
      completed INTEGER NOT NULL DEFAULT 0,
      progress_percent INTEGER NOT NULL DEFAULT 0,
      completed_segments TEXT,
      assigned_at INTEGER,
      verified INTEGER NOT NULL DEFAULT 0,
      verified_progress_percent INTEGER,
      revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (student_id, lesson_id)
    );
    CREATE TABLE lesson_activities (
      id TEXT PRIMARY KEY,
      lesson_id TEXT NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      visible INTEGER NOT NULL DEFAULT 1,
      release_at INTEGER
    );
    CREATE TABLE activity_progress (
      activity_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'not_started',
      progress_percent INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 0,
      score INTEGER,
      graded_at INTEGER,
      last_activity_at INTEGER,
      submission_json TEXT,
      revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (activity_id, student_id)
    );
  `);

  // 两个班：cls-a 归 teacher-a，cls-b 归 teacher-b；课节 les-a 同属两个班。
  db.prepare('INSERT INTO lessons (id, title, creator_id) VALUES (?, ?, ?)').run('les-a', '课节 A', 'teacher-a');
  db.prepare('INSERT INTO lessons (id, title, creator_id) VALUES (?, ?, ?)').run('les-b', '课节 B', 'teacher-b');
  db.prepare('INSERT INTO classes (id, owner_user_id) VALUES (?, ?)').run('cls-a', 'teacher-a');
  db.prepare('INSERT INTO classes (id, owner_user_id) VALUES (?, ?)').run('cls-b', 'teacher-b');
  db.prepare('INSERT INTO class_students (class_id, student_id) VALUES (?, ?)').run('cls-a', 'stu-a');
  db.prepare('INSERT INTO class_students (class_id, student_id) VALUES (?, ?)').run('cls-a', 'stu-b');
  db.prepare('INSERT INTO class_students (class_id, student_id) VALUES (?, ?)').run('cls-b', 'stu-x');
  db.prepare('INSERT INTO schedules (id, lesson_id, class_id) VALUES (?, ?, ?)').run('sch-a', 'les-a', 'cls-a');
  db.prepare('INSERT INTO schedules (id, lesson_id, class_id) VALUES (?, ?, ?)').run('sch-b', 'les-b', 'cls-b');
  db.prepare('INSERT INTO schedules (id, lesson_id, class_id) VALUES (?, ?, ?)').run('sch-a2', 'les-a', 'cls-b');

  db.prepare('INSERT INTO lesson_activities (id, lesson_id, order_index, title) VALUES (?, ?, ?, ?)').run(
    'act-1',
    'les-a',
    1,
    '活动一',
  );
  db.prepare('INSERT INTO lesson_activities (id, lesson_id, order_index, title) VALUES (?, ?, ?, ?)').run(
    'act-2',
    'les-a',
    2,
    '活动二',
  );
  db.prepare('INSERT INTO lesson_activities (id, lesson_id, order_index, title, visible) VALUES (?, ?, ?, ?, 0)').run(
    'act-hidden',
    'les-a',
    3,
    '隐藏活动',
  );
  db.prepare(
    'INSERT INTO lesson_activities (id, lesson_id, order_index, title, release_at) VALUES (?, ?, ?, ?, ?)',
  ).run('act-future', 'les-a', 4, '未发布活动', Date.now() + 60_000);

  db.prepare(
    `INSERT INTO student_lesson_progress
       (student_id, lesson_id, completed, progress_percent, verified, verified_progress_percent, revision)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('stu-a', 'les-a', 1, 100, 1, 100, 500);
  db.prepare(
    `INSERT INTO student_lesson_progress
       (student_id, lesson_id, completed, progress_percent, verified, verified_progress_percent, revision)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('stu-b', 'les-a', 0, 40, 0, null, 300);
  db.prepare(
    `INSERT INTO student_lesson_progress
       (student_id, lesson_id, completed, progress_percent, verified, verified_progress_percent, revision)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('stu-x', 'les-a', 0, 10, 0, null, 400);

  db.prepare(
    `INSERT INTO activity_progress
       (activity_id, student_id, status, progress_percent, verified, score, graded_at, last_activity_at, revision)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('act-1', 'stu-a', 'graded', 100, 1, 95, 3000, 2500, 700);
  db.prepare(
    `INSERT INTO activity_progress
       (activity_id, student_id, status, progress_percent, verified, score, graded_at, last_activity_at, revision)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('act-1', 'stu-b', 'in_progress', 30, 0, null, null, 2000, 200);
  db.prepare(
    `INSERT INTO activity_progress
       (activity_id, student_id, status, progress_percent, verified, score, graded_at, last_activity_at, revision)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('act-2', 'stu-a', 'submitted', 100, 0, null, null, 2600, 600);
  db.prepare(
    `INSERT INTO activity_progress
       (activity_id, student_id, status, progress_percent, verified, score, graded_at, last_activity_at, revision)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('act-hidden', 'stu-a', 'submitted', 100, 0, null, null, 2600, 800);
  return db;
}

const STUDENT_A = { userId: 'stu-a', studentId: 'stu-a', role: 'student' };
const TEACHER_A = { userId: 'teacher-a', username: 'teacher-a', role: 'teacher' };
const ADMIN = { userId: 'admin-1', role: 'administrator' };

describe('ProgressReadService', () => {
  let db: Database.Database;
  let service: ProgressReadService;

  beforeEach(() => {
    db = createDb();
    service = new ProgressReadService(db);
  });

  afterEach(() => db.close());

  it('学生调用 list* 一律 403，不返回空数组（避免被当作探测手段）', async () => {
    await expect(
      runWithLessonViewer(STUDENT_A, () => service.listLessonProgress({ lessonId: 'les-a' })),
    ).rejects.toMatchObject({ code: 'PROGRESS_READ_FORBIDDEN', reason: 'not_staff' });
    await expect(
      runWithLessonViewer(STUDENT_A, () => service.listActivityProgress({ lessonId: 'les-a', activityId: 'act-1' })),
    ).rejects.toMatchObject({ code: 'PROGRESS_READ_FORBIDDEN', reason: 'not_staff' });
  });

  it('没有登录用户时拒绝', async () => {
    await expect(service.listLessonProgress({ lessonId: 'les-a' })).rejects.toMatchObject({ reason: 'no_viewer' });
    await expect(service.getMyProgress({ lessonId: 'les-a' })).rejects.toMatchObject({ reason: 'no_viewer' });
  });

  it('教师读取课节逐生进度，lastActivityAt 由活动行派生（排除隐藏活动）', async () => {
    const rows = await runWithLessonViewer(TEACHER_A, () => service.listLessonProgress({ lessonId: 'les-a' }));
    expect(rows.map((row) => row.studentId)).toEqual(['stu-a', 'stu-b', 'stu-x']);
    expect(rows[0]).toMatchObject({
      studentId: 'stu-a',
      lessonId: 'les-a',
      progressPercent: 100,
      completed: true,
      verified: true,
      verifiedProgressPercent: 100,
      lastActivityAt: 2600,
      revision: 500,
    });
    expect(rows[1]).toMatchObject({ studentId: 'stu-b', verifiedProgressPercent: null, lastActivityAt: 2000 });
  });

  it('classId 把结果收窄到该班学生', async () => {
    const rows = await runWithLessonViewer(TEACHER_A, () =>
      service.listLessonProgress({ lessonId: 'les-a', classId: 'cls-a' }),
    );
    expect(rows.map((row) => row.studentId)).toEqual(['stu-a', 'stu-b']);
  });

  it('教师传别班 classId 被拒（同课节被多个班共用时不得越权）', async () => {
    await expect(
      runWithLessonViewer(TEACHER_A, () => service.listLessonProgress({ lessonId: 'les-a', classId: 'cls-b' })),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('sinceRevision 只返回该版本之后变化的行', async () => {
    const rows = await runWithLessonViewer(TEACHER_A, () =>
      service.listLessonProgress({ lessonId: 'les-a', sinceRevision: 350 }),
    );
    expect(rows.map((row) => row.studentId)).toEqual(['stu-a', 'stu-x']);
    expect(rows[0].revision).toBe(500);
  });

  it('看不到的课节直接 403', async () => {
    await expect(
      runWithLessonViewer(TEACHER_A, () => service.listLessonProgress({ lessonId: 'les-b' })),
    ).rejects.toBeInstanceOf(ProgressReadAccessError);
  });

  it('管理员不受班级归属限制', async () => {
    const rows = await runWithLessonViewer(ADMIN, () =>
      service.listLessonProgress({ lessonId: 'les-a', classId: 'cls-b' }),
    );
    expect(rows.map((row) => row.studentId)).toEqual(['stu-x']);
  });

  it('活动级明细带 xuean: 命名空间，入参带前缀也能查', async () => {
    const rows = await runWithLessonViewer(TEACHER_A, () =>
      service.listActivityProgress({ lessonId: 'les-a', activityId: 'xuean:act-1' }),
    );
    expect(rows.map((row) => `${row.activityId}:${row.studentId}`)).toEqual(['xuean:act-1:stu-a', 'xuean:act-1:stu-b']);
    expect(rows[0]).toMatchObject({
      status: 'graded',
      progressPercent: 100,
      verified: true,
      score: 95,
      gradedAt: 3000,
      lastActivityAt: 2500,
      revision: 700,
    });
  });

  it('隐藏与未发布活动不出现在活动级明细里', async () => {
    const hidden = await runWithLessonViewer(TEACHER_A, () =>
      service.listActivityProgress({ lessonId: 'les-a', activityId: 'act-hidden' }),
    );
    expect(hidden).toEqual([]);
    const future = await runWithLessonViewer(TEACHER_A, () =>
      service.listActivityProgress({ lessonId: 'les-a', activityId: 'act-future' }),
    );
    expect(future).toEqual([]);
  });

  it('活动级明细同样支持 classId 与 sinceRevision', async () => {
    const byClass = await runWithLessonViewer(TEACHER_A, () =>
      service.listActivityProgress({ lessonId: 'les-a', activityId: 'act-1', classId: 'cls-a' }),
    );
    expect(byClass.map((row) => row.studentId)).toEqual(['stu-a', 'stu-b']);

    const byRevision = await runWithLessonViewer(TEACHER_A, () =>
      service.listActivityProgress({ lessonId: 'les-a', activityId: 'act-1', sinceRevision: 500 }),
    );
    expect(byRevision.map((row) => row.studentId)).toEqual(['stu-a']);
  });

  it('getMyProgress 返回学生本人进度与全部可见活动', async () => {
    const view = await runWithLessonViewer(STUDENT_A, () => service.getMyProgress({ lessonId: 'les-a' }));
    expect(view).toMatchObject({ lessonId: 'les-a', progressPercent: 100, completed: true });
    expect(view.activities.map((item) => `${item.activityId}:${item.status}`)).toEqual([
      'xuean:act-1:graded',
      'xuean:act-2:submitted',
    ]);
    expect(view.activities[0]).toMatchObject({ progressPercent: 100, verified: true, score: 95 });
  });

  it('getMyProgress 对没有进度的活动给出 not_started 骨架', async () => {
    const view = await runWithLessonViewer(STUDENT_A, () => service.getMyProgress({ lessonId: 'les-a' }));
    db.prepare('DELETE FROM activity_progress WHERE activity_id = ? AND student_id = ?').run('act-2', 'stu-a');
    const after = await runWithLessonViewer(STUDENT_A, () => service.getMyProgress({ lessonId: 'les-a' }));
    expect(after.activities[1]).toMatchObject({ activityId: 'xuean:act-2', status: 'not_started', progressPercent: 0 });
    expect(view.activities).toHaveLength(2);
  });

  it('getMyProgress 对教师返回零值骨架（不 403）', async () => {
    const view = await runWithLessonViewer(TEACHER_A, () => service.getMyProgress({ lessonId: 'les-a' }));
    expect(view).toEqual({ lessonId: 'les-a', progressPercent: 0, completed: false, activities: [] });
  });

  it('getMyProgress 对看不到的课节拒绝', async () => {
    await expect(
      runWithLessonViewer(STUDENT_A, () => service.getMyProgress({ lessonId: 'les-b' })),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });
});
