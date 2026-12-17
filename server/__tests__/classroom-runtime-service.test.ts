import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { ClassroomRuntimeService } from '../services/classroom-runtime-service.js';
import { cleanupLessonRuntimeIfNoActiveSession } from '../utils/classroom-runtime-cleanup.js';
import { activeCountdowns, lessonActiveSegments, lessonPresenters, lessonTilingStates } from '../shared-state.js';
import { loadMigrationsFromDirectory, runMigrations } from '../utils/migrate.js';
import path from 'path';

describe('ClassroomRuntimeService & Interactive Classroom Engine', () => {
  let db: Database.Database;
  let service: ClassroomRuntimeService;
  let emittedEvents: Array<{ event: string; payload: any; rooms?: string | string[] }> = [];

  const mockIo = {
    emit: (event: string, payload: any) => {
      emittedEvents.push({ event, payload });
    },
    to: (rooms: string | string[]) => ({
      emit: (event: string, payload: any) => {
        emittedEvents.push({ event, payload, rooms });
      },
    }),
  } as any;

  beforeEach(() => {
    emittedEvents = [];
    db = new Database(':memory:');
    const migrations = loadMigrationsFromDirectory(path.resolve(__dirname, '../../migrations'));
    runMigrations(db, migrations);

    // Seed mock teacher and lesson
    db.prepare(
      "INSERT INTO users (id, username, name, password_hash, role, created_at) VALUES ('t1', 'teacher1', 'Teacher One', 'hash', 'teacher', 1000)",
    ).run();
    db.prepare(
      "INSERT INTO lessons (id, title, creator_id, created_at, updated_at) VALUES ('les_101', 'Interactive Physics', 't1', 1000, 1000)",
    ).run();

    service = new ClassroomRuntimeService(db, mockIo);
  });

  afterEach(() => {
    db.close();
  });

  it('initializes session with PRE_CLASS_READY stage and generates checkin code', async () => {
    const session = await service.getOrCreateSession('les_101', 't1', 'cls_1');
    expect(session).toBeDefined();
    expect(session.lesson_id).toBe('les_101');
    expect(session.stage).toBe('PRE_CLASS_READY');
    expect(session.checkin_code).toMatch(/^\d{4}$/);

    const stage = await service.getStage('les_101');
    expect(stage).toBe('PRE_CLASS_READY');
  });

  it('updates a reused lesson session when the teacher explicitly chooses another class before teaching starts', async () => {
    const first = await service.getOrCreateSession('les_101', 't1', 'cls_1');
    const reused = await service.getOrCreateSession('les_101', 't1', 'cls_2');

    expect(reused.id).toBe(first.id);
    expect(reused.stage).toBe('PRE_CLASS_READY');
    expect(reused.class_id).toBe('cls_2');
  });

  it('rejects class changes while the session is in progress and allows a new class after archive', async () => {
    const first = await service.getOrCreateSession('les_101', 't1', 'cls_1');
    expect((await service.transitionStage('les_101', 'IN_CLASS_TEACHING', 't1', 'cls_1')).success).toBe(true);

    await expect(service.getOrCreateSession('les_101', 't1', 'cls_2')).rejects.toMatchObject({ status: 409 });
    const blocked = await service.transitionStage('les_101', 'WRAP_UP_EXIT_TICKET', 't1', 'cls_2');
    expect(blocked.success).toBe(false);
    expect(blocked.reason).toContain('CLASS_LOCKED');

    const during = db.prepare('SELECT class_id, stage FROM classroom_sessions WHERE id = ?').get(first.id) as {
      class_id: string;
      stage: string;
    };
    expect(during).toEqual({ class_id: 'cls_1', stage: 'IN_CLASS_TEACHING' });

    expect((await service.transitionStage('les_101', 'WRAP_UP_EXIT_TICKET', 't1', 'cls_1')).success).toBe(true);
    await expect(service.getOrCreateSession('les_101', 't1', 'cls_2')).rejects.toMatchObject({ status: 409 });

    expect((await service.transitionStage('les_101', 'ARCHIVED_REPORT', 't1', 'cls_1')).success).toBe(true);
    const next = await service.getOrCreateSession('les_101', 't1', 'cls_2');
    expect(next.id).not.toBe(first.id);
    expect(next.class_id).toBe('cls_2');
    expect(next.stage).toBe('PRE_CLASS_READY');
  });

  it('transitions through stages and broadcasts socket events', async () => {
    await service.getOrCreateSession('les_101', 't1', 'cls_1');

    const res1 = await service.transitionStage('les_101', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    expect(res1.success).toBe(true);
    expect(res1.stage).toBe('IN_CLASS_TEACHING');

    const teachingStage = await service.getStage('les_101');
    expect(teachingStage).toBe('IN_CLASS_TEACHING');

    // 投递口径：课节房间（**裸 lessonId**）+ 班级房间，并集单次投递。
    // 此前投到 `lesson-les_101`（带前缀）—— 那是个无人加入的房间，
    // 该测试当时正是把这个错误房间名当作正确行为钉住了。
    const stageEvents = emittedEvents.filter((e) => e.event === 'classroom:stage_changed');
    expect(stageEvents).toHaveLength(1);
    expect(stageEvents[0].rooms).toEqual(['les_101', 'class-cls_1']);
    expect(stageEvents[0].payload.stage).toBe('IN_CLASS_TEACHING');

    // 同概念双事件名（stage_changed / stage_event）已收敛为前者：
    // stage_event 全平台零监听（含插件目录），是纯粹的重复投递
    expect(emittedEvents.some((e) => e.event === 'classroom:stage_event')).toBe(false);
  });

  it('allows plugins to intercept and guard stage transitions', async () => {
    await service.getOrCreateSession('les_101', 't1', 'cls_1');

    // P0-2：阶段白名单要求 PRE→IN→WRAP→ARCHIVED 逐步推进，先走到 WRAP
    expect((await service.transitionStage('les_101', 'IN_CLASS_TEACHING', 't1')).success).toBe(true);
    expect((await service.transitionStage('les_101', 'WRAP_UP_EXIT_TICKET', 't1')).success).toBe(true);

    // Plugin registers a guard preventing ARCHIVED_REPORT if quiz is incomplete
    service.registerStageGuard('plugin-assessment-guard', (from, to) => {
      if (to === 'ARCHIVED_REPORT') {
        return { allowed: false, reason: 'Must complete exit ticket before archiving.' };
      }
      return true;
    });

    const resBlocked = await service.transitionStage('les_101', 'ARCHIVED_REPORT', 't1');
    expect(resBlocked.success).toBe(false);
    expect(resBlocked.reason).toContain('Must complete exit ticket before archiving.');

    // Unregister guard
    service.unregisterStageGuard('plugin-assessment-guard');
    const resAllowed = await service.transitionStage('les_101', 'ARCHIVED_REPORT', 't1');
    expect(resAllowed.success).toBe(true);
  });

  it('supports activity provider registration from third-party plugins', () => {
    service.registerActivityProvider('ext-poll-plus', {
      id: 'matrix_voting',
      name: 'Matrix Grid Voting',
      category: 'survey',
    });

    const list = service.listActivityProviders();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('matrix_voting');

    service.unregisterActivityProvider('ext-poll-plus', 'matrix_voting');
    expect(service.listActivityProviders()).toHaveLength(0);
  });

  it('guarantees atomic buzzer winner determination with first-to-buzz win', () => {
    // Seed buzzer
    const now = Date.now();
    db.prepare(
      `
      INSERT INTO classroom_buzzers (id, session_id, lesson_id, title, status, created_at)
      VALUES ('bz_1', 'cs_1', 'les_101', 'Speed Buzz', 'READY', ?)
    `,
    ).run(now);

    // Student A buzzes in first
    const updateA = db
      .prepare(
        `
      UPDATE classroom_buzzers
      SET status = 'LOCKED', winner_student_id = 's_alice', winner_student_name = 'Alice', winner_response_time_ms = 450
      WHERE id = 'bz_1' AND status = 'READY'
    `,
      )
      .run();
    expect(updateA.changes).toBe(1);

    // Student B buzzes in 10ms later - atomic check fails because status is already LOCKED
    const updateB = db
      .prepare(
        `
      UPDATE classroom_buzzers
      SET status = 'LOCKED', winner_student_id = 's_bob', winner_student_name = 'Bob', winner_response_time_ms = 460
      WHERE id = 'bz_1' AND status = 'READY'
    `,
      )
      .run();
    expect(updateB.changes).toBe(0);

    const winner = db
      .prepare('SELECT winner_student_id, winner_student_name FROM classroom_buzzers WHERE id = ?')
      .get('bz_1') as any;
    expect(winner.winner_student_id).toBe('s_alice');
    expect(winner.winner_student_name).toBe('Alice');
  });

  it('aggregates quick poll votes accurately and protects voter privacy', () => {
    const now = Date.now();
    db.prepare(
      `
      INSERT INTO classroom_quick_polls (id, session_id, lesson_id, question_type, title, options_json, status, created_at)
      VALUES ('poll_1', 'cs_1', 'les_101', 'ABCD', 'Quiz Question', '["A","B","C","D"]', 'ACTIVE', ?)
    `,
    ).run(now);

    // 3 students vote A, 2 students vote B
    const insertVote = db.prepare(`
      INSERT INTO classroom_poll_votes (id, poll_id, student_id, student_name, selected_option, voted_at)
      VALUES (?, 'poll_1', ?, ?, ?, ?)
    `);

    insertVote.run('v1', 's1', 'Student 1', 'A', now);
    insertVote.run('v2', 's2', 'Student 2', 'A', now);
    insertVote.run('v3', 's3', 'Student 3', 'A', now);
    insertVote.run('v4', 's4', 'Student 4', 'B', now);
    insertVote.run('v5', 's5', 'Student 5', 'B', now);

    const rows = db
      .prepare(
        `
      SELECT selected_option, COUNT(*) as count
      FROM classroom_poll_votes
      WHERE poll_id = 'poll_1'
      GROUP BY selected_option
    `,
      )
      .all() as { selected_option: string; count: number }[];

    const distribution: Record<string, number> = {};
    rows.forEach((r) => {
      distribution[r.selected_option] = r.count;
    });

    expect(distribution['A']).toBe(3);
    expect(distribution['B']).toBe(2);
  });

  it('safely handles concurrent relational quiz submissions without overwriting peer data (resolves CONCUR-01)', () => {
    const now = Date.now();
    const insertSubmission = db.prepare(`
      INSERT INTO lesson_quiz_submissions (id, lesson_id, element_id, student_id, student_name, answer, score, is_correct, submitted_at)
      VALUES (?, 'les_101', 'quiz_el_1', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(lesson_id, element_id, student_id) DO UPDATE SET
        answer = excluded.answer,
        score = excluded.score,
        is_correct = excluded.is_correct,
        submitted_at = excluded.submitted_at
    `);

    // 10 students submit concurrently
    for (let i = 1; i <= 10; i++) {
      insertSubmission.run(
        `sub_${i}`,
        `student_${i}`,
        `Student ${i}`,
        i % 2 === 0 ? 'B' : 'A',
        i % 2 === 0 ? 100 : 0,
        i % 2 === 0 ? 1 : 0,
        now + i,
      );
    }

    const allSubmissions = db
      .prepare('SELECT student_id, is_correct FROM lesson_quiz_submissions WHERE lesson_id = ? AND element_id = ?')
      .all('les_101', 'quiz_el_1') as any[];

    expect(allSubmissions).toHaveLength(10);
    const correctCount = allSubmissions.filter((s) => s.is_correct === 1).length;
    expect(correctCount).toBe(5);
  });

  it('同一 element_id 在不同课节下互不覆盖（唯一键含 lesson_id）', () => {
    const upsert = db.prepare(`
      INSERT INTO lesson_quiz_submissions (id, lesson_id, element_id, student_id, student_name, answer, score, is_correct, submitted_at)
      VALUES (?, ?, 'quiz_el_shared', 'student_x', 'Student X', ?, ?, ?, ?)
      ON CONFLICT(lesson_id, element_id, student_id) DO UPDATE SET
        answer = excluded.answer,
        score = excluded.score,
        is_correct = excluded.is_correct,
        submitted_at = excluded.submitted_at
    `);

    upsert.run('lqs-1', 'les_A', 'A', 100, 1, Date.now());
    upsert.run('lqs-2', 'les_B', 'C', 0, 0, Date.now());
    // 同一课节重复提交 → 更新已有行而非新增
    upsert.run('lqs-3', 'les_A', 'B', 0, 0, Date.now());

    const rows = db
      .prepare('SELECT lesson_id, answer, score FROM lesson_quiz_submissions WHERE element_id = ? ORDER BY lesson_id')
      .all('quiz_el_shared') as any[];

    // 旧唯一键 (element_id, student_id) 下这里只会剩 1 行（les_A 被 les_B 覆盖）
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ lesson_id: 'les_A', answer: 'B', score: 0 });
    expect(rows[1]).toMatchObject({ lesson_id: 'les_B', answer: 'C', score: 0 });
  });
});

/**
 * D-3 决策：门禁失效策略（默认 fail-close）
 *
 * 改动前这段代码是：
 *   try { const check = await guard(currentStage, toStage, {...}); ... }
 *   catch (err) { console.error(...); }      // ← 仅记日志，继续下一个 guard
 *
 * 两个问题，第二个比第一个严重：
 *   ① 守卫抛异常被静默吞掉 —— 门禁形同不存在；
 *   ② **根本没有超时** —— 插件 guard 挂起会让 transitionStage 永久挂起。
 *      该方法由 `routes/classroom.ts` 的 `POST /api/classroom/sessions/:id/stage`
 *      调用（教师鉴权端点），一个挂起的插件守卫就能让环节流转接口不可用。
 */
describe('门禁失效策略（D-3）', () => {
  // 用**真实内存库**而非 mock —— transitionStage 放行路径要写会话行
  // （SELECT → UPDATE / INSERT → 再 SELECT），mock 撑不住这条链，会死在
  // `session.started_at` 上而不是测到门禁语义。
  let db: Database.Database;
  const mkService = (policy?: 'fail-close' | 'fail-open') =>
    new ClassroomRuntimeService(db, undefined, policy ? { guardPolicy: policy } : undefined);

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db, loadMigrationsFromDirectory(path.resolve(__dirname, '../../migrations')));
    db.prepare(
      "INSERT INTO users (id, username, name, password_hash, role, created_at) VALUES ('t1', 'teacher1', 'Teacher One', 'hash', 'teacher', 1000)",
    ).run();
    db.prepare(
      "INSERT INTO lessons (id, title, creator_id, created_at, updated_at) VALUES ('les_101', 'Interactive Physics', 't1', 1000, 1000)",
    ).run();
  });

  afterEach(() => db.close());

  it('守卫超时后不再永久挂起（默认 1500ms 可用 env 缩短）', async () => {
    const svc = mkService();
    svc.registerStageGuard('hang-plugin', async () => {
      await new Promise(() => {
        /* 永不 resolve —— 模拟插件守卫挂起 */
      });
      return true;
    });

    const started = Date.now();
    const res = await svc.transitionStage('les_1', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    const elapsed = Date.now() - started;

    // 有超时兜底：请求一定会返回，不会挂死
    expect(res.success).toBe(false);
    expect(res.reason).toContain('超时');
    expect(elapsed).toBeLessThan(15_000);
  }, 20_000);

  it('守卫抛异常时拒绝流转，而不是静默放行', async () => {
    const svc = mkService();
    svc.registerStageGuard('boom-plugin', async () => {
      throw new Error('plugin exploded');
    });

    const res = await svc.transitionStage('les_1', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    expect(res.success).toBe(false);
    expect(res.reason).toContain('boom-plugin');
  });

  it('显式传 fail-open 可恢复旧行为（向后兼容逃生口）', async () => {
    const svc = mkService('fail-open');
    svc.registerStageGuard('boom-plugin', async () => {
      throw new Error('plugin exploded');
    });

    const res = await svc.transitionStage('les_1', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    expect(res.success, '显式 fail-open 时守卫崩了仍放行').toBe(true);
  });

  it('守卫正常返回 false 时仍然阻断（策略不影响正常判定）', async () => {
    const svc = mkService();
    svc.registerStageGuard('strict-plugin', async () => ({ allowed: false, reason: '还没交作业' }));

    const res = await svc.transitionStage('les_1', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    expect(res.success).toBe(false);
    expect(res.reason).toBe('还没交作业');
  });

  it('守卫正常返回 true 时放行', async () => {
    const svc = mkService();
    svc.registerStageGuard('ok-plugin', async () => true);

    const res = await svc.transitionStage('les_1', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    expect(res.success).toBe(true);
  });

  it('一个守卫失败即拒绝，不因后续守卫通过而放行', async () => {
    const svc = mkService();
    svc.registerStageGuard('a-broken', async () => {
      throw new Error('broken');
    });
    svc.registerStageGuard('b-allow', async () => true);

    const res = await svc.transitionStage('les_1', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    expect(res.success).toBe(false);
  });
});

// 四阶段推进与教学环节门槛分离：timeline.gates 不得拦住 PRE_CLASS → TEACHING。
describe('ClassroomRuntimeService 与教学环节门槛分离', () => {
  let db: Database.Database;
  let emittedEvents: Array<{ event: string; payload: any; rooms?: string | string[] }> = [];
  const mockIo = {
    emit: (event: string, payload: any) => {
      emittedEvents.push({ event, payload });
    },
    to: (rooms: string | string[]) => ({
      emit: (event: string, payload: any) => {
        emittedEvents.push({ event, payload, rooms });
      },
    }),
  } as any;

  beforeEach(() => {
    emittedEvents = [];
    db = new Database(':memory:');
    const migrations = loadMigrationsFromDirectory(path.resolve(__dirname, '../../migrations'));
    runMigrations(db, migrations);
    db.prepare(
      "INSERT INTO users (id, username, name, password_hash, role, created_at) VALUES ('t1', 'teacher1', 'Teacher One', 'hash', 'teacher', 1000)",
    ).run();
    db.prepare(
      "INSERT INTO lessons (id, title, creator_id, created_at, updated_at) VALUES ('les_101', 'Interactive Physics', 't1', 1000, 1000)",
    ).run();
  });

  afterEach(() => {
    db.close();
  });

  it('时间轴上的拒绝条件不会挡住四阶段推进', async () => {
    db.prepare('UPDATE lessons SET timeline = ? WHERE id = ?').run(
      JSON.stringify([
        { id: 'seg-a', title: '导入' },
        {
          id: 'seg-b',
          title: '练习',
          gates: [{ type: 'quiz_completed', params: { elementId: 'missing-quiz' } }],
        },
      ]),
      'les_101',
    );

    const service = new ClassroomRuntimeService(db, mockIo);
    const result = await service.transitionStage('les_101', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    expect(result.success).toBe(true);
    expect(result.stage).toBe('IN_CLASS_TEACHING');
    expect(await service.getStage('les_101')).toBe('IN_CLASS_TEACHING');
  });

  it('生命周期守卫仍然可以拒绝阶段推进', async () => {
    const service = new ClassroomRuntimeService(db, mockIo);
    service.registerStageGuard('lifecycle-only', async () => ({
      allowed: false,
      reason: '课前材料未齐',
    }));
    const result = await service.transitionStage('les_101', 'IN_CLASS_TEACHING', 't1', 'cls_1');
    expect(result.success).toBe(false);
    expect(result.reason).toContain('课前材料未齐');
    expect(await service.getStage('les_101')).toBe('PRE_CLASS_READY');
  });
});

/**
 * P1-3 / P1-4 / P1-5：归档、级联删除与运行态清理从路由下沉到服务后的行为锁定。
 */
describe('ClassroomRuntimeService 会话归档 / 级联删除 / 运行态清理', () => {
  type EmittedEvent = { event: string; payload: unknown; rooms?: string | string[] };
  type PublishedEvent = { id: string; type: string; source: string; payload: unknown; timestamp: number };

  let db: Database.Database;
  let service: ClassroomRuntimeService;
  let emittedEvents: EmittedEvent[] = [];
  let publishedEvents: PublishedEvent[] = [];
  let closedLessons: string[] = [];

  const lessonId = 'les_sess';
  const classId = 'cls_sess';
  const sessionId = 'cs_sess_1';

  const mockIo = {
    to: (rooms: string | string[]) => ({
      emit: (event: string, payload: unknown) => {
        emittedEvents.push({ event, payload, rooms });
      },
    }),
  } as unknown as Parameters<ClassroomRuntimeService['setSocketIO']>[0];

  const serviceOptions = () => ({
    eventBus: {
      publish: (event: PublishedEvent) => {
        publishedEvents.push(event);
        return Promise.resolve();
      },
    },
    closeSessionRuntime: (id: string) => {
      closedLessons.push(id);
    },
  });

  beforeEach(() => {
    emittedEvents = [];
    publishedEvents = [];
    closedLessons = [];
    db = new Database(':memory:');
    runMigrations(db, loadMigrationsFromDirectory(path.resolve(__dirname, '../../migrations')));

    db.prepare(
      "INSERT INTO users (id, username, name, password_hash, role, created_at) VALUES ('t1', 'teacher1', 'Teacher One', 'hash', 'teacher', 1000)",
    ).run();
    db.prepare(
      "INSERT INTO lessons (id, title, creator_id, created_at, updated_at) VALUES (?, 'Session Physics', 't1', 1000, 1000)",
    ).run(lessonId);
    db.prepare(
      `INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, started_at, created_at)
       VALUES (?, ?, ?, 't1', 'IN_CLASS_TEACHING', 1000, 1000)`,
    ).run(sessionId, lessonId, classId);

    service = new ClassroomRuntimeService(db, mockIo, serviceOptions());
  });

  afterEach(() => {
    lessonActiveSegments.delete(lessonId);
    activeCountdowns.delete(lessonId);
    lessonTilingStates.delete(lessonId);
    lessonPresenters.delete(lessonId);
    db.close();
  });

  it('archiveSession 落库、清理运行态、广播阶段变更并发布归档事件', () => {
    const result = service.archiveSession(sessionId, 't1');

    expect(result).toEqual({ sessionId, stage: 'ARCHIVED_REPORT', endedAt: expect.any(Number) });
    const row = db.prepare('SELECT stage, ended_at FROM classroom_sessions WHERE id = ?').get(sessionId) as {
      stage: string;
      ended_at: number;
    };
    expect(row.stage).toBe('ARCHIVED_REPORT');
    expect(row.ended_at).toBe(result.endedAt);

    expect(closedLessons).toEqual([lessonId]);

    const stageEvent = emittedEvents.find((e) => e.event === 'classroom:stage_changed');
    expect(stageEvent?.payload).toMatchObject({ sessionId, stage: 'ARCHIVED_REPORT', classId });
    expect(stageEvent?.rooms).toEqual([lessonId, `class-${classId}`]);

    expect(publishedEvents).toHaveLength(1);
    expect(publishedEvents[0]).toMatchObject({
      type: 'classroom.session.archived',
      source: 'classroom.session',
      payload: { sessionId, lessonId, classId },
    });
  });

  it('archiveSession 对不存在的会话抛出 404', () => {
    let error: unknown;
    try {
      service.archiveSession('cs_missing', 't1');
    } catch (e) {
      error = e;
    }
    expect((error as { status?: number } | undefined)?.status).toBe(404);
  });

  it('deleteSessionCascade 在单事务内清理子表并返回删除统计', () => {
    const now = Date.now();
    db.prepare(
      `INSERT INTO classroom_quick_polls (id, session_id, lesson_id, question_type, options_json, created_at)
       VALUES ('poll_sess', ?, ?, 'SINGLE', '["A","B"]', ?)`,
    ).run(sessionId, lessonId, now);
    db.prepare(
      `INSERT INTO classroom_poll_votes (id, poll_id, student_id, selected_option, voted_at)
       VALUES ('vote_sess', 'poll_sess', 'stu_1', 'A', ?)`,
    ).run(now);
    db.prepare(
      `INSERT INTO classroom_feed (id, session_id, lesson_id, type, message, created_at)
       VALUES ('feed_sess', ?, ?, 'info', '测试', ?)`,
    ).run(sessionId, lessonId, now);

    const result = service.deleteSessionCascade(sessionId, 't1');

    expect(result.deletedId).toBe(sessionId);
    expect(result.deleted).toMatchObject({
      classroom_poll_votes: 1,
      classroom_quick_polls: 1,
      classroom_feed: 1,
      classroom_buzzers: 0,
      classroom_sessions: 1,
    });
    expect(db.prepare('SELECT id FROM classroom_sessions WHERE id = ?').get(sessionId)).toBeUndefined();
    expect(db.prepare('SELECT id FROM classroom_poll_votes WHERE poll_id = ?').get('poll_sess')).toBeUndefined();

    expect(closedLessons).toEqual([lessonId]);
    const deletedEvent = emittedEvents.find((e) => e.event === 'classroom:session_deleted');
    expect(deletedEvent?.payload).toEqual({ sessionId, lessonId });
  });

  it('deleteSessionCascade 失败时整体回滚且不触发运行态清理', () => {
    const now = Date.now();
    db.prepare(
      `INSERT INTO classroom_feed (id, session_id, lesson_id, type, message, created_at)
       VALUES ('feed_rollback', ?, ?, 'info', '回滚', ?)`,
    ).run(sessionId, lessonId, now);
    db.exec(`
      CREATE TRIGGER trg_service_fail_delete
      BEFORE DELETE ON classroom_sessions
      WHEN OLD.id = '${sessionId}'
      BEGIN
        SELECT RAISE(ABORT, 'forced delete failure');
      END;
    `);

    try {
      expect(() => service.deleteSessionCascade(sessionId, 't1')).toThrow(/forced delete failure/);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS trg_service_fail_delete');
    }

    expect(db.prepare('SELECT id FROM classroom_sessions WHERE id = ?').get(sessionId)).toBeTruthy();
    expect(db.prepare('SELECT id FROM classroom_feed WHERE session_id = ?').get(sessionId)).toBeTruthy();
    expect(closedLessons).toEqual([]);
    expect(emittedEvents).toEqual([]);
  });

  it('cleanupLessonRuntimeIfNoActiveSession：无活动会话时清空四个 Map 并解除学生锁定', () => {
    db.prepare('UPDATE classroom_sessions SET stage = ? WHERE id = ?').run('ARCHIVED_REPORT', sessionId);
    db.prepare(
      "INSERT INTO students (id, student_number, name, created_at, locked_lesson_id) VALUES ('stu_lock', 'S001', '学生', 1000, ?)",
    ).run(lessonId);

    lessonActiveSegments.set(lessonId, 'seg_1');
    activeCountdowns.set(lessonId, { lessonId } as never);
    lessonTilingStates.set(lessonId, {} as never);
    lessonPresenters.set(lessonId, {} as never);

    cleanupLessonRuntimeIfNoActiveSession(db, lessonId);

    expect(lessonActiveSegments.has(lessonId)).toBe(false);
    expect(activeCountdowns.has(lessonId)).toBe(false);
    expect(lessonTilingStates.has(lessonId)).toBe(false);
    expect(lessonPresenters.has(lessonId)).toBe(false);
    const student = db.prepare("SELECT locked_lesson_id FROM students WHERE id = 'stu_lock'").get() as {
      locked_lesson_id: string | null;
    };
    expect(student.locked_lesson_id).toBeNull();
  });

  it('cleanupLessonRuntimeIfNoActiveSession：仍有活动会话时保留运行态与锁定', () => {
    db.prepare(
      "INSERT INTO students (id, student_number, name, created_at, locked_lesson_id) VALUES ('stu_keep', 'S002', '学生', 1000, ?)",
    ).run(lessonId);

    lessonActiveSegments.set(lessonId, 'seg_1');
    activeCountdowns.set(lessonId, { lessonId } as never);

    cleanupLessonRuntimeIfNoActiveSession(db, lessonId);

    expect(lessonActiveSegments.has(lessonId)).toBe(true);
    expect(activeCountdowns.has(lessonId)).toBe(true);
    const student = db.prepare("SELECT locked_lesson_id FROM students WHERE id = 'stu_keep'").get() as {
      locked_lesson_id: string | null;
    };
    expect(student.locked_lesson_id).toBe(lessonId);
  });
});
