import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { CoursewareService } from '../services/courseware-service.js';
import { resolveOrCreateCoursewareAttempt } from '../utils/courseware-attempt.js';
// 回填脚本与迁移 098 配套：这里只测纯函数（窗口推断），不碰真实库文件。
import { resolveAttemptLesson, resolveTargetDbPath } from '../../scripts/backfill-courseware-attempt-lesson.mjs';

/**
 * Issue IL1BKS：旧链路 `courseware_attempt` 的课节归属。
 *
 * 迁移 098 之前 attempt 不知道自己属于哪节课，教师端成绩浮层按课节过滤只能靠 085 的
 * Surface 关联；旧课件（html-applet / 导入课包）没有关联，教师端什么都看不到。
 * 这里守住三条写入路径与一条回填推断：
 *   1. access-token 创建 attempt 时写 lesson_id；
 *   2. 复用同一 active attempt 时只补 NULL，不把已有归属改记到别的课节；
 *   3. adopt 认领哨兵 attempt 时补 lesson_id；
 *   4. 存量按「班级 × 课堂会话时间窗」推断：唯一命中才归位，多候选不猜。
 */
describe('courseware attempt lesson attribution (Issue IL1BKS)', () => {
  const branch = `att-lesson-${Date.now()}`;
  const coursewareId = `cw-${branch}`;
  const coursewareUuid = `cw-uuid-${branch}`;
  const studentId = `stu-${branch}`;
  const classId = `cls-${branch}`;
  const lessonA = `lesson-a-${branch}`;
  const lessonB = `lesson-b-${branch}`;
  const guestAttempt = `att-guest-${branch}`;
  const service = new CoursewareService();

  beforeAll(() => {
    const db = kernelContainer.db;
    const now = Date.now();
    db.prepare(
      'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(classId, '课节归属班', '', 'pass', now);
    db.prepare(
      'INSERT OR REPLACE INTO students (id, student_number, name, email, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(studentId, `${branch}-no`, '归属学生', 'att@test', now);
    db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      studentId,
      now,
    );
    db.prepare(
      'INSERT OR REPLACE INTO courseware (id, uuid, name, type, entry, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(coursewareId, coursewareUuid, '课节归属课件', 'html', 'index.html', now);
    // 哨兵 attempt：没有 lesson_id，等待 /adopt 认领时补课节
    db.prepare(
      'INSERT OR REPLACE INTO courseware_attempt (id, courseware_id, student_id, started_at, status) VALUES (?, ?, ?, ?, ?)',
    ).run(guestAttempt, coursewareId, 'guest', now, 'active');
  });

  afterAll(() => {
    const db = kernelContainer.db;
    db.prepare('DELETE FROM courseware_attempt WHERE courseware_id = ?').run(coursewareId);
    db.prepare('DELETE FROM courseware WHERE id = ?').run(coursewareId);
    db.prepare('DELETE FROM class_students WHERE class_id = ?').run(classId);
    db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
    db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
    db.prepare('DELETE FROM classroom_sessions WHERE class_id = ?').run(classId);
  });

  it('access-token 路径创建 attempt 时写入课节', () => {
    const resolved = resolveOrCreateCoursewareAttempt(
      kernelContainer.db,
      coursewareId,
      { role: 'student', studentId },
      { lessonId: lessonA },
    );
    const row = kernelContainer.db
      .prepare('SELECT lesson_id FROM courseware_attempt WHERE id = ?')
      .get(resolved.attemptId) as { lesson_id: string | null };
    expect(row.lesson_id).toBe(lessonA);
  });

  it('复用 active attempt 时只补 NULL：已有课节不被改记到别的课节', () => {
    const first = resolveOrCreateCoursewareAttempt(
      kernelContainer.db,
      coursewareId,
      { role: 'student', studentId },
      { lessonId: lessonB },
    );
    const row = kernelContainer.db
      .prepare('SELECT lesson_id FROM courseware_attempt WHERE id = ?')
      .get(first.attemptId) as { lesson_id: string | null };
    expect(row.lesson_id).toBe(lessonA);
  });

  it('adopt 认领哨兵 attempt 时补 lesson_id', async () => {
    const result = await service.adoptAttempt(guestAttempt, { role: 'student', studentId }, { lessonId: lessonA });
    expect(result.adopted).toBe(true);
    const row = kernelContainer.db
      .prepare('SELECT student_id, lesson_id FROM courseware_attempt WHERE id = ?')
      .get(guestAttempt) as { student_id: string; lesson_id: string | null };
    expect(row.student_id).toBe(studentId);
    expect(row.lesson_id).toBe(lessonA);

    // 已归属的行不再被后续认领改课节
    await service.adoptAttempt(guestAttempt, { role: 'student', studentId }, { lessonId: lessonB });
    const after = kernelContainer.db
      .prepare('SELECT lesson_id FROM courseware_attempt WHERE id = ?')
      .get(guestAttempt) as { lesson_id: string | null };
    expect(after.lesson_id).toBe(lessonA);
  });

  it('存量回填：时间窗唯一命中才归位，多课节候选不猜', () => {
    const db = kernelContainer.db;
    const base = 1_700_000_000_000;
    const minutes = (n: number) => n * 60 * 1000;
    const insertSession = db.prepare(
      `INSERT OR REPLACE INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, started_at, ended_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    // A 的主题未结束（ended_at 为空，按 4h 宽限算窗口）；B 在 60 分钟后开始，两段窗口会重叠
    insertSession.run(`cs-a-${branch}`, lessonA, classId, 'teacher', 'IN_CLASS', base, null, base);
    insertSession.run(`cs-b-${branch}`, lessonB, classId, 'teacher', 'IN_CLASS', base + minutes(60), null, base);

    // 落在 A 的窗口内（B 还没开始）→ 唯一命中 A
    expect(
      resolveAttemptLesson(db, { student_id: studentId, started_at: base + minutes(10), lesson_id: null }),
    ).toMatchObject({ lessonId: lessonA, reason: 'attributed' });

    // A 的宽限窗口已过、B 还在窗口内 → 唯一命中 B
    expect(
      resolveAttemptLesson(db, { student_id: studentId, started_at: base + minutes(290), lesson_id: null }),
    ).toMatchObject({ lessonId: lessonB, reason: 'attributed' });

    // A、B 两个窗口都命中 → 不猜
    expect(
      resolveAttemptLesson(db, { student_id: studentId, started_at: base + minutes(90), lesson_id: null }),
    ).toMatchObject({ lessonId: null, reason: 'ambiguous' });

    // 学生不在任何班级（或没有窗口命中）→ 保持 NULL
    expect(
      resolveAttemptLesson(db, { student_id: `unknown-${branch}`, started_at: base, lesson_id: null }),
    ).toMatchObject({ lessonId: null, reason: 'unattributed' });

    // 已有归属的行直接跳过，不会被回填改成别的课节
    expect(resolveAttemptLesson(db, { student_id: studentId, started_at: base, lesson_id: lessonB })).toMatchObject({
      lessonId: lessonB,
      reason: 'already',
    });
  });
});

/**
 * 回填脚本的目标库定位（回归：曾照搬 site-backup 的 resolveDbPath，把 cwd 当数据目录，
 * 在仓库根目录跑到不存在的 <repo>/educational_os.db，better-sqlite3 顺手建出空库，
 * 于是误报「还没有 lesson_id 列」）。
 */
describe('backfill target db path (Issue IL1BKS)', () => {
  const cwd = process.cwd();
  const saved = { ...process.env };

  afterAll(() => {
    process.env = { ...saved };
  });

  it('--db 优先级最高，并解析成绝对路径', () => {
    process.env.OPENLEARN_DB_PATH = '/env/from-env.db';
    expect(resolveTargetDbPath(['--db', 'relative/target.db'])).toBe(
      `${cwd}/relative/target.db`.replace(/\/\/+/g, '/'),
    );
  });

  it('未传 --db 时按 OPENLEARN_DB_PATH → OPENLEARN_DATA_DIR → 仓库内默认库', () => {
    delete process.env.OPENLEARN_DATA_DIR;
    process.env.OPENLEARN_DB_PATH = '/env/explicit.db';
    expect(resolveTargetDbPath([])).toBe('/env/explicit.db');

    delete process.env.OPENLEARN_DB_PATH;
    process.env.OPENLEARN_DATA_DIR = '/env/data-dir';
    expect(resolveTargetDbPath([])).toBe('/env/data-dir/educational_os.db');

    delete process.env.OPENLEARN_DATA_DIR;
    // 默认不再是 process.cwd()，而是仓库内的 packages/core/db/educational_os.db
    expect(resolveTargetDbPath([])).toMatch(/packages\/core\/db\/educational_os\.db$/);
  });
});
