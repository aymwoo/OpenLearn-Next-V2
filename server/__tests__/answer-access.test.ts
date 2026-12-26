/**
 * 统一答题通道 · 对象级鉴权与字段投影（阶段 1）。
 *
 * 覆盖四类 actor（学生 / 教师 / 管理员 / 插件）在「课堂内、课节级、班级级、无边界」
 * 四种活动挂载方式下的读取矩阵，以及匿名活动的身份去标识。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMigrationsFromDirectory, runMigrations } from '../utils/migrate.js';
import type { AccessSession } from '../services/class-access.js';
import {
  answerActorFromSession,
  authorizeAnswerActivityRead,
  authorizeAnswerActivityStaff,
  authorizeAnswerSessionActor,
  projectAnswerActivityFor,
  projectAnswerSessionFor,
  type AnswerActor,
} from '../services/answer/answer-access.js';
import {
  ensureAnswerActivityBinding,
  getAnswerActivity,
  getAnswerSession,
  startAnswerSession,
} from '../services/answer/answer-service.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

const NOW = 1_700_000_000_000;
const teacherA: AccessSession = { userId: 'usr-t-a', username: 'ta', role: 'teacher' };
const teacherB: AccessSession = { userId: 'usr-t-b', username: 'tb', role: 'teacher' };
const admin: AccessSession = { userId: 'usr-admin', username: 'admin', role: 'administrator' };
const studentA: AccessSession = { userId: 'stu-a', studentId: 'stu-a', username: 'sa', role: 'student' };
const studentB: AccessSession = { userId: 'stu-b', studentId: 'stu-b', username: 'sb', role: 'student' };

function actorOf(session: AccessSession): AnswerActor {
  const actor = answerActorFromSession(session);
  if (!actor) throw new Error('actor missing');
  return actor;
}

const pluginActor: AnswerActor = {
  kind: 'plugin',
  pluginId: 'demo-plugin',
  capabilities: new Set(['answer:type:register']),
};

describe('answer-access · 活动鉴权与投影', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, loadMigrationsFromDirectory(MIGRATIONS_DIR));

    db.prepare(
      'INSERT INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?,?,?,?,?,?)',
    ).run('cls-a', '甲班', '', 'pass-a', 'usr-t-a', NOW);
    db.prepare(
      'INSERT INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?,?,?,?,?,?)',
    ).run('cls-b', '乙班', '', 'pass-b', 'usr-t-b', NOW);
    for (const [id, name] of [
      ['stu-a', '甲班学生'],
      ['stu-b', '乙班学生'],
    ] as const) {
      db.prepare('INSERT INTO students (id, name, created_at) VALUES (?,?,?)').run(id, name, NOW);
    }
    db.prepare('INSERT INTO class_students (class_id, student_id, joined_at) VALUES (?,?,?)').run(
      'cls-a',
      'stu-a',
      NOW,
    );
    db.prepare('INSERT INTO class_students (class_id, student_id, joined_at) VALUES (?,?,?)').run(
      'cls-b',
      'stu-b',
      NOW,
    );
    db.prepare(
      'INSERT INTO lessons (id, title, content, timeline, progress_mode, progress_conditions, creator_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run('les-a', '甲课', null, null, 'manual', null, 'usr-t-a', NOW, NOW);
    db.prepare(
      'INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, started_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run('sess-a', 'les-a', 'cls-a', 'usr-t-a', 'IN_CLASS_TEACHING', '1234', NOW, NOW);
  });

  afterEach(() => db.close());

  function seedActivity(overrides: Record<string, unknown> = {}) {
    const result = ensureAnswerActivityBinding(db, {
      sourceType: 'poll',
      sourceId: `poll-${Math.random().toString(36).slice(2, 10)}`,
      title: '课堂投票',
      lessonId: 'les-a',
      classId: 'cls-a',
      classroomSessionId: 'sess-a',
      ...overrides,
    });
    if (!result.ok) throw new Error('seed failed');
    return result.value;
  }

  it('staff：本班教师 / 管理员放行，外班教师与学生拒绝', () => {
    const activity = seedActivity();
    expect(authorizeAnswerActivityStaff(db, actorOf(teacherA), activity).ok).toBe(true);
    expect(authorizeAnswerActivityStaff(db, actorOf(admin), activity).ok).toBe(true);
    expect(authorizeAnswerActivityStaff(db, actorOf(teacherB), activity)).toMatchObject({ ok: false, status: 403 });
    expect(authorizeAnswerActivityStaff(db, actorOf(studentA), activity)).toMatchObject({ ok: false, status: 403 });
    expect(authorizeAnswerActivityStaff(db, pluginActor, activity)).toMatchObject({ ok: false, status: 403 });
  });

  it('read：本班学生可读，外班学生 403；draft 对学生不可见', () => {
    const activity = seedActivity();
    expect(authorizeAnswerActivityRead(db, actorOf(studentA), activity).ok).toBe(true);
    expect(authorizeAnswerActivityRead(db, actorOf(studentB), activity)).toMatchObject({ ok: false, status: 403 });

    const draft = seedActivity({ status: 'draft' });
    expect(authorizeAnswerActivityRead(db, actorOf(studentA), draft)).toMatchObject({ ok: false, status: 403 });
    // 教师看自己的草稿没问题
    expect(authorizeAnswerActivityRead(db, actorOf(teacherA), draft).ok).toBe(true);
  });

  it('无课节 / 无班级边界的活动：教师侧失败关闭，学生侧按全局活动放行', () => {
    const activity = seedActivity({ lessonId: null, classId: null, classroomSessionId: null });
    expect(authorizeAnswerActivityStaff(db, actorOf(teacherA), activity)).toMatchObject({ ok: false, status: 403 });
    expect(authorizeAnswerActivityRead(db, actorOf(teacherA), activity)).toMatchObject({ ok: false, status: 403 });
    expect(authorizeAnswerActivityRead(db, actorOf(studentB), activity).ok).toBe(true);
  });

  it('插件只能读自己创建的 activity', () => {
    const own = seedActivity({ pluginId: 'demo-plugin' });
    const others = seedActivity({ pluginId: 'other-plugin' });
    expect(authorizeAnswerActivityRead(db, pluginActor, own).ok).toBe(true);
    expect(authorizeAnswerActivityRead(db, pluginActor, others)).toMatchObject({ ok: false, status: 403 });
  });

  it('会话级：本人可读，他人 403，教师按 staff 口径，匿名会话对学生不可读', () => {
    const activity = seedActivity();
    const started = startAnswerSession(db, { activityId: activity.id, studentId: 'stu-a', now: NOW });
    if (!started.ok) throw new Error('start failed');
    const session = getAnswerSession(db, started.value.session.id)!;

    expect(authorizeAnswerSessionActor(db, actorOf(studentA), session, activity).ok).toBe(true);
    expect(authorizeAnswerSessionActor(db, actorOf(studentB), session, activity)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(authorizeAnswerSessionActor(db, actorOf(teacherA), session, activity).ok).toBe(true);
    expect(authorizeAnswerSessionActor(db, actorOf(teacherB), session, activity)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(authorizeAnswerSessionActor(db, actorOf(admin), session, activity).ok).toBe(true);
    expect(authorizeAnswerSessionActor(db, pluginActor, session, activity)).toMatchObject({ ok: false, status: 403 });

    const anonymous = seedActivity({ identityMode: 'anonymous' });
    const anonStart = startAnswerSession(db, { activityId: anonymous.id, anonKey: 'hmac-x', now: NOW });
    if (!anonStart.ok) throw new Error('anon start failed');
    const anonSession = getAnswerSession(db, anonStart.value.session.id)!;
    expect(authorizeAnswerSessionActor(db, actorOf(studentA), anonSession, anonymous)).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it('投影：学生看不到活动创建人；匿名活动对非管理员隐藏 studentId', () => {
    const activity = seedActivity({ createdBy: 'usr-t-a' });
    const asStudent = projectAnswerActivityFor(actorOf(studentA), activity);
    expect(asStudent.createdBy).toBeNull();
    expect(projectAnswerActivityFor(actorOf(teacherA), activity).createdBy).toBe('usr-t-a');

    const named = seedActivity();
    const started = startAnswerSession(db, { activityId: named.id, studentId: 'stu-a' });
    if (!started.ok) throw new Error('start failed');
    const session = getAnswerSession(db, started.value.session.id)!;
    expect(projectAnswerSessionFor(actorOf(teacherA), session, named).studentId).toBe('stu-a');

    const anonymous = seedActivity({ identityMode: 'anonymous' });
    const anon = startAnswerSession(db, { activityId: anonymous.id, anonKey: 'hmac-y' });
    if (!anon.ok) throw new Error('anon failed');
    const anonSession = getAnswerSession(db, anon.value.session.id)!;
    expect(projectAnswerSessionFor(actorOf(teacherA), anonSession, anonymous).studentId).toBeNull();

    // 匿名活动下万一落了实名（历史/迁移数据），非管理员仍然看不到身份，管理员保留以便审计
    db.prepare(
      `INSERT INTO answer_sessions (id, activity_id, student_id, attempt_no, status, started_at, revision, created_at, updated_at)
       VALUES ('ans-anon-mixed', ?, 'stu-a', 1, 'in_progress', ?, 0, ?, ?)`,
    ).run(anonymous.id, NOW, NOW, NOW);
    const mixed = getAnswerSession(db, 'ans-anon-mixed')!;
    expect(projectAnswerSessionFor(actorOf(teacherA), mixed, anonymous).studentId).toBeNull();
    expect(projectAnswerSessionFor(actorOf(admin), mixed, anonymous).studentId).toBe('stu-a');
  });

  it('actor 派生：角色口径与 resolveSessionRole 一致（subRole 管理员归一）', () => {
    expect(answerActorFromSession(null)).toBeNull();
    expect(answerActorFromSession({ userId: 'u1', role: 'teacher' })?.kind).toBe('teacher');
    expect(answerActorFromSession({ userId: 'u1', role: 'teacher', subRole: 'administrator' })?.kind).toBe('admin');
    expect(answerActorFromSession({ userId: 's1', studentId: 's1', role: 'student' })).toMatchObject({
      kind: 'student',
      studentId: 's1',
    });
  });

  it('活动 DTO / 会话 DTO 的 JSON 里不出现 anon_key 与 answer_key_json', () => {
    const activity = seedActivity();
    const started = startAnswerSession(db, { activityId: activity.id, anonKey: 'hmac-secret' });
    if (!started.ok) throw new Error('start failed');
    const serialized = JSON.stringify(getAnswerActivity(db, activity.id));
    expect(serialized).not.toContain('anon_key');
    expect(serialized).not.toContain('answer_key');
    expect(JSON.stringify(getAnswerSession(db, started.value.session.id))).not.toContain('hmac-secret');
  });
});
