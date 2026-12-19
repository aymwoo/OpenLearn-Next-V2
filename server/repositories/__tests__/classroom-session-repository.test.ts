import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { loadMigrationsFromDirectory, runMigrations } from '../../utils/migrate.js';
import {
  SqliteClassroomSessionRepository,
  type ClassroomSessionActiveRow,
  type ClassroomSessionListQuery,
  type ClassroomSessionListRow,
  type ClassroomSessionRepository,
  type ClassroomSessionRow,
  type ClassroomSessionLifecyclePatch,
  type ClassroomStudentActiveRow,
  type CreateClassroomSessionInput,
} from '../classroom-session-repository.js';
import { ClassroomRuntimeService } from '../../services/classroom-runtime-service.js';
import { ClassroomSessionService } from '../../services/classroom-session-service.js';

/**
 * P5-5：`classroom_sessions` 仓储试点。
 *
 * 两条断言支撑「试点成立」：
 *   1. SQLite 实现的行为与迁移前服务内 SQL 等价（读写各路径）；
 *   2. `ClassroomRuntimeService` 只依赖仓储接口 —— 注入内存实现后，会话读写
 *      完全不需要建库（用一张空 `:memory:` 库即可跑通创建 → 推进 → 归档）。
 *
 * 第 2 条是这次分层的真正验收点：如果服务里还残留 `classroom_sessions` 的 SQL，
 * 空库会在 prepare 阶段直接报 `no such table`，测试不可能通过。
 */

/** 内存实现：只实现接口，不碰 SQL。 */
class InMemoryClassroomSessionRepository implements ClassroomSessionRepository {
  private rows = new Map<string, ClassroomSessionRow>();
  /** 视图状态（服务层用 json_set 写的那些字段），键为会话 id。 */
  private viewState = new Map<string, Record<string, unknown>>();
  /** 选课关系：studentId → classId[]；不设置时 `findStudentActive` 返回 null。 */
  private enrollments = new Map<string, string[]>();

  /** 按 created_at 升序模拟 `ORDER BY created_at DESC LIMIT 1`。 */
  private latestOf(lessonId: string, predicate: (row: ClassroomSessionRow) => boolean): ClassroomSessionRow | null {
    const matches = [...this.rows.values()]
      .filter((row) => row.lesson_id === lessonId && predicate(row))
      .sort((a, b) => a.created_at - b.created_at);
    return matches.length > 0 ? matches[matches.length - 1] : null;
  }

  findLatest(lessonId: string): ClassroomSessionRow | null {
    return this.latestOf(lessonId, () => true);
  }

  findLatestStage(lessonId: string): string | null {
    return this.findLatest(lessonId)?.stage ?? null;
  }

  findLatestActive(lessonId: string, archivedStage: string): ClassroomSessionRow | null {
    return this.latestOf(lessonId, (row) => row.stage !== archivedStage);
  }

  findById(id: string): ClassroomSessionRow | null {
    const row = this.rows.get(id);
    if (!row) return null;
    return { ...row, settings_json: JSON.stringify({ viewState: this.viewState.get(id) ?? {} }) };
  }

  /** 测试辅助：登记选课关系（接口语义需要 `class_students` 表，内存实现用 Map）。 */
  enroll(studentId: string, classId: string): void {
    const list = this.enrollments.get(studentId) ?? [];
    if (!list.includes(classId)) list.push(classId);
    this.enrollments.set(studentId, list);
  }

  private project(row: ClassroomSessionRow): ClassroomSessionListRow {
    return {
      id: row.id,
      lesson_id: row.lesson_id,
      class_id: row.class_id,
      teacher_id: (row.teacher_id as string | null) ?? null,
      stage: row.stage,
      current_segment_id: (row.current_segment_id as string | null) ?? null,
      checkin_code: (row.checkin_code as string | null) ?? null,
      focus_mode: (row.focus_mode as number | boolean | undefined) ?? 0,
      started_at: row.started_at ?? null,
      ended_at: row.ended_at ?? null,
      created_at: row.created_at,
      teaching_mode_id: (row.teaching_mode_id as string | null) ?? null,
      academic_year: (row.academic_year as string | null) ?? null,
      lesson_title: null,
      class_name: null,
    };
  }

  listPage(query: ClassroomSessionListQuery): { total: number; rows: ClassroomSessionListRow[] } {
    const stage = query.stage && query.stage !== 'all' ? query.stage.trim() : '';
    const keyword = query.search?.trim() ?? '';
    const matches = [...this.rows.values()]
      .filter((row) => {
        if (query.classId?.trim() && row.class_id !== query.classId.trim()) return false;
        if (query.lessonId?.trim() && row.lesson_id !== query.lessonId.trim()) return false;
        if (stage && row.stage !== stage) return false;
        if (!stage && query.status === 'active' && row.stage === query.archivedStage) return false;
        if (!stage && query.status === 'archived' && row.stage !== query.archivedStage) return false;
        if (query.academicYear?.trim() && row.academic_year !== query.academicYear.trim()) return false;
        if (keyword && !row.id.includes(keyword)) return false;
        return true;
      })
      .sort((a, b) => b.created_at - a.created_at);

    return {
      total: matches.length,
      rows: matches.slice(query.offset, query.offset + query.limit).map((row) => this.project(row)),
    };
  }

  listActive(query: {
    archivedStage: string;
    ownership: { clause: string | null; params: string[] };
    limit: number;
  }): ClassroomSessionActiveRow[] {
    return [...this.rows.values()]
      .filter((row) => row.stage !== query.archivedStage)
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, query.limit)
      .map((row) => {
        const { checkin_code: _checkin, ...rest } = this.project(row);
        return rest;
      });
  }

  findStudentActive(studentId: string, archivedStage: string): ClassroomStudentActiveRow | null {
    const classIds = this.enrollments.get(studentId) ?? [];
    const row = [...this.rows.values()]
      .filter((item) => item.class_id !== null && classIds.includes(item.class_id) && item.stage !== archivedStage)
      .sort((a, b) => {
        const priority = (stage: string) => (['IN_CLASS_TEACHING', 'WRAP_UP_EXIT_TICKET'].includes(stage) ? 0 : 1);
        return priority(a.stage) - priority(b.stage) || b.created_at - a.created_at;
      })[0];
    if (!row) return null;
    return {
      session_id: row.id,
      lesson_id: row.lesson_id,
      class_id: row.class_id as string,
      stage: row.stage,
      started_at: row.started_at ?? null,
      created_at: row.created_at,
      lesson_title: null,
      class_name: null,
    };
  }

  private patchViewState(id: string, patch: Record<string, unknown>): void {
    this.viewState.set(id, { ...(this.viewState.get(id) ?? {}), ...patch });
  }

  setViewStatePage(id: string, page: number): void {
    this.patchViewState(id, { currentPage: page });
  }

  setCurrentSegmentId(id: string, segmentId: string | null): void {
    const row = this.rows.get(id);
    if (row) row.current_segment_id = segmentId;
  }

  setViewStateActivity(id: string, activityId: string | null): void {
    this.patchViewState(id, { activeActivityId: activityId });
  }

  setViewStateOpenState(id: string, openStateJson: string): void {
    this.patchViewState(id, { openState: JSON.parse(openStateJson) });
  }

  create(input: CreateClassroomSessionInput): void {
    this.rows.set(input.id, {
      id: input.id,
      lesson_id: input.lessonId,
      class_id: input.classId,
      teacher_id: input.teacherId,
      stage: 'PRE_CLASS_READY',
      checkin_code: input.checkinCode,
      created_at: input.createdAt,
      academic_year: input.academicYear,
      started_at: null,
      ended_at: null,
    });
  }

  updateClassId(id: string, classId: string): void {
    const row = this.rows.get(id);
    if (row) row.class_id = classId;
  }

  updateLifecycle(id: string, patch: ClassroomSessionLifecyclePatch): void {
    const row = this.rows.get(id);
    if (!row) return;
    row.stage = patch.stage;
    row.class_id = patch.classId ?? row.class_id;
    row.started_at = patch.startedAt;
    row.ended_at = patch.endedAt;
  }

  setStageAndEndedAt(id: string, stage: string, endedAt: number): void {
    const row = this.rows.get(id);
    if (!row) return;
    row.stage = stage;
    row.ended_at = endedAt;
  }

  deleteById(id: string): number {
    return this.rows.delete(id) ? 1 : 0;
  }
}

describe('SqliteClassroomSessionRepository', () => {
  let db: Database.Database;
  let repo: SqliteClassroomSessionRepository;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db, loadMigrationsFromDirectory(path.resolve(__dirname, '../../../migrations')));
    repo = new SqliteClassroomSessionRepository(db);
  });

  afterEach(() => db.close());

  const input = (overrides: Partial<CreateClassroomSessionInput> = {}): CreateClassroomSessionInput => ({
    id: 'cs_repo_1',
    lessonId: 'les_repo',
    classId: 'cls_1',
    teacherId: 't1',
    checkinCode: '1234',
    createdAt: 1000,
    academicYear: '2025-2026',
    ...overrides,
  });

  it('create → findById/findLatest 读回同一行，初始阶段为 PRE_CLASS_READY', () => {
    repo.create(input());

    const row = repo.findById('cs_repo_1');
    expect(row).toMatchObject({
      id: 'cs_repo_1',
      lesson_id: 'les_repo',
      class_id: 'cls_1',
      stage: 'PRE_CLASS_READY',
      checkin_code: '1234',
    });
    expect(repo.findLatestStage('les_repo')).toBe('PRE_CLASS_READY');
    expect(repo.findLatest('les_repo')?.id).toBe('cs_repo_1');
  });

  it('findLatestActive 排除归档阶段；findLatest 仍能看到归档行', () => {
    repo.create(input({ id: 'cs_old', createdAt: 1000 }));
    repo.create(input({ id: 'cs_new', createdAt: 2000 }));
    repo.setStageAndEndedAt('cs_new', 'ARCHIVED_REPORT', 3000);

    expect(repo.findLatestActive('les_repo', 'ARCHIVED_REPORT')?.id).toBe('cs_old');
    expect(repo.findLatest('les_repo')?.id).toBe('cs_new');
  });

  it('updateLifecycle 的 classId 为 null 时保留原班级（coalesce 语义）', () => {
    repo.create(input());
    repo.updateLifecycle('cs_repo_1', { stage: 'IN_CLASS_TEACHING', classId: null, startedAt: 1500, endedAt: null });

    const row = repo.findById('cs_repo_1');
    expect(row).toMatchObject({ stage: 'IN_CLASS_TEACHING', class_id: 'cls_1', started_at: 1500, ended_at: null });
  });

  it('updateClassId 与 deleteById 生效，删除不存在的行返回 0', () => {
    repo.create(input());
    repo.updateClassId('cs_repo_1', 'cls_2');
    expect(repo.findById('cs_repo_1')?.class_id).toBe('cls_2');

    expect(repo.deleteById('cs_repo_1')).toBe(1);
    expect(repo.findById('cs_repo_1')).toBeNull();
    expect(repo.deleteById('cs_repo_1')).toBe(0);
  });
});

describe('SqliteClassroomSessionRepository 只读查询与视图状态', () => {
  let db: Database.Database;
  let repo: SqliteClassroomSessionRepository;

  const base = (overrides: Partial<CreateClassroomSessionInput>): CreateClassroomSessionInput => ({
    id: 'cs_r1',
    lessonId: 'les_r',
    classId: 'cls_r',
    teacherId: 't1',
    checkinCode: '1234',
    createdAt: 1000,
    academicYear: '2025-2026',
    ...overrides,
  });

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db, loadMigrationsFromDirectory(path.resolve(__dirname, '../../../migrations')));
    repo = new SqliteClassroomSessionRepository(db);

    const now = Date.now();
    db.prepare('INSERT INTO lessons (id, title, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
      'les_r',
      '仓储只读课节',
      't1',
      now,
      now,
    );
    db.prepare('INSERT INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
      'cls_r',
      '仓储只读班级',
      't1',
      now,
    );
    db.prepare('INSERT INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      'cls_r',
      'stu_r',
      now,
    );

    repo.create(base({ id: 'cs_r1', createdAt: 1000 }));
    repo.create(base({ id: 'cs_r2', createdAt: 2000 }));
    repo.setStageAndEndedAt('cs_r2', 'ARCHIVED_REPORT', 2100);
  });

  afterEach(() => db.close());

  const ownership = { clause: null, params: [] as string[] };
  const query = (overrides: Partial<ClassroomSessionListQuery> = {}): ClassroomSessionListQuery => ({
    archivedStage: 'ARCHIVED_REPORT',
    ownership,
    limit: 20,
    offset: 0,
    ...overrides,
  });

  it('listPage 按 status / stage / search / 学年过滤，并返回同一 WHERE 下的总数', () => {
    expect(repo.listPage(query()).total).toBe(2);

    expect(repo.listPage(query({ status: 'active' })).rows.map((r) => r.id)).toEqual(['cs_r1']);
    expect(repo.listPage(query({ status: 'archived' })).rows.map((r) => r.id)).toEqual(['cs_r2']);
    // stage 优先于 status（历史口径）。
    expect(repo.listPage(query({ status: 'active', stage: 'ARCHIVED_REPORT' })).total).toBe(1);
    expect(repo.listPage(query({ stage: 'all' })).total).toBe(2);

    expect(repo.listPage(query({ search: 'cs_r1' })).rows.map((r) => r.id)).toEqual(['cs_r1']);
    expect(repo.listPage(query({ academicYear: '2025-2026' })).total).toBe(2);
    expect(repo.listPage(query({ academicYear: '2024-2025' })).total).toBe(0);

    // 非管理员归属片段为空令牌口径：1 = 0 必须原样拼进 WHERE。
    expect(repo.listPage(query({ ownership: { clause: '1 = 0', params: [] } })).total).toBe(0);

    const page1 = repo.listPage(query({ limit: 1, offset: 0 }));
    expect(page1.total).toBe(2);
    expect(page1.rows).toHaveLength(1);
    expect(repo.listPage(query({ limit: 1, offset: 1 })).rows[0].id).toBe('cs_r1');

    // JOIN 到的课节 / 班级展示名在仓储层就已带回。
    expect(repo.listPage(query({ status: 'active' })).rows[0]).toMatchObject({
      lesson_title: '仓储只读课节',
      class_name: '仓储只读班级',
    });
  });

  it('listActive 排除归档阶段、遵守 limit，且不下发 checkin_code', () => {
    const rows = repo.listActive({ archivedStage: 'ARCHIVED_REPORT', ownership, limit: 10 });
    expect(rows.map((r) => r.id)).toEqual(['cs_r1']);
    expect('checkin_code' in rows[0]).toBe(false);
    expect(repo.listActive({ archivedStage: 'ARCHIVED_REPORT', ownership, limit: 0 })).toEqual([]);
  });

  it('findStudentActive 只返回选课班级的非归档会话', () => {
    expect(repo.findStudentActive('stu_r', 'ARCHIVED_REPORT')?.session_id).toBe('cs_r1');
    expect(repo.findStudentActive('stu-not-enrolled', 'ARCHIVED_REPORT')).toBeNull();
  });

  it('视图状态写入走 json_set：互不覆盖，且 current_segment_id 独立落列', () => {
    repo.setViewStatePage('cs_r1', 3);
    repo.setViewStateActivity('cs_r1', 'act_9');
    repo.setViewStateOpenState('cs_r1', JSON.stringify({ gate: 'open' }));
    repo.setCurrentSegmentId('cs_r1', 'seg_7');

    const row = repo.findById('cs_r1');
    const settings = JSON.parse(String(row?.settings_json ?? '{}'));
    expect(settings.viewState).toEqual({
      currentPage: 3,
      activeActivityId: 'act_9',
      openState: { gate: 'open' },
    });
    expect(row?.current_segment_id).toBe('seg_7');
  });
});

describe('ClassroomSessionService 注入内存仓储（无需建库）', () => {
  it('列表 / 详情 / 活跃会话 / 学生当前课堂 / 视图状态全程只走仓储接口', () => {
    // 故意不给 classroom_sessions 表：服务若残留该表 SQL，这里会直接 no such table。
    // 投票 / 抢答器属于另外的表，不在本次仓储范围内，给最小结构让详情查询可跑。
    const emptyDb = new Database(':memory:');
    emptyDb.exec(`
      CREATE TABLE classroom_quick_polls (id TEXT, session_id TEXT, status TEXT, options_json TEXT, created_at INTEGER);
      CREATE TABLE classroom_poll_votes (poll_id TEXT);
      CREATE TABLE classroom_buzzers (id TEXT, session_id TEXT, created_at INTEGER);
    `);
    const sessions = new InMemoryClassroomSessionRepository();
    sessions.create({
      id: 'cs_mem',
      lessonId: 'les_mem',
      classId: 'cls_mem',
      teacherId: 't1',
      checkinCode: '9999',
      createdAt: 1000,
      academicYear: '2025-2026',
    });
    sessions.setStageAndEndedAt('cs_mem', 'IN_CLASS_TEACHING', 1100);
    sessions.enroll('stu_mem', 'cls_mem');

    const service = new ClassroomSessionService(emptyDb, sessions);
    try {
      const list = service.listSessions({
        filters: { lessonId: 'les_mem' },
        actor: { isAdmin: true, tokens: [] },
      });
      expect(list.total).toBe(1);
      expect(list.items[0]).toMatchObject({ id: 'cs_mem', stage: 'IN_CLASS_TEACHING' });
      // 内存投影没有 lessons / classes 表，展示名回落到默认文案。
      expect(list.items[0].lessonTitle).toBe('未命名课程');

      expect(service.getSessionDetail('les_mem').session?.id).toBe('cs_mem');
      expect(service.getActiveSessionForLesson('les_mem')?.id).toBe('cs_mem');
      expect(service.listActiveSessions({ isAdmin: true, tokens: [] }).map((r) => r.id)).toEqual(['cs_mem']);

      const student = service.getStudentActiveSession('stu_mem');
      expect(student).toMatchObject({ sessionId: 'cs_mem', lessonId: 'les_mem', classId: 'cls_mem' });

      expect(service.updateViewState('cs_mem', { currentPage: 2, activeSegmentId: 'seg_1' })).toEqual({
        currentPage: 2,
      });
      const fresh = sessions.findById('cs_mem');
      expect(JSON.parse(String(fresh?.settings_json ?? '{}')).viewState.currentPage).toBe(2);
      expect(fresh?.current_segment_id).toBe('seg_1');
      expect(service.updateViewState('cs_missing', { currentPage: 1 })).toBeNull();
    } finally {
      emptyDb.close();
    }
  });
});

describe('classroom_sessions SQL 只存在于仓储', () => {
  it('两个服务文件不再出现该表的 SQL 语句', () => {
    const files = ['classroom-session-service.ts', 'classroom-runtime-service.ts'];
    for (const file of files) {
      const source = fs.readFileSync(path.resolve(__dirname, '../../services', file), 'utf8');
      expect(source, `${file} 仍持有 classroom_sessions SQL`).not.toMatch(
        /\b(?:FROM|INTO|UPDATE|JOIN)\s+classroom_sessions\b/i,
      );
    }
  });
});
describe('ClassroomRuntimeService 注入内存仓储（无需建库）', () => {
  it('创建 → 推进 → 归档全程只走仓储接口，空库也能通过', async () => {
    // 故意不给任何表：服务若残留 classroom_sessions SQL，这里会直接 no such table。
    const emptyDb = new Database(':memory:');
    const sessions = new InMemoryClassroomSessionRepository();
    const archivedLessons: string[] = [];
    const service = new ClassroomRuntimeService(emptyDb, undefined, {
      sessionRepository: sessions,
      closeSessionRuntime: (lessonId) => archivedLessons.push(lessonId),
    });

    try {
      const created = await service.getOrCreateSession('les_mem', 't1', 'cls_1');
      expect(created).toMatchObject({ lesson_id: 'les_mem', class_id: 'cls_1', stage: 'PRE_CLASS_READY' });
      expect(await service.getStage('les_mem')).toBe('PRE_CLASS_READY');

      const advanced = await service.transitionStage('les_mem', 'IN_CLASS_TEACHING', 't1', 'cls_1');
      expect(advanced).toEqual({ success: true, stage: 'IN_CLASS_TEACHING' });
      expect(sessions.findById(created.id)).toMatchObject({ stage: 'IN_CLASS_TEACHING' });
      expect(sessions.findById(created.id)?.started_at).toEqual(expect.any(Number));

      const archived = service.archiveSession(created.id, 't1');
      expect(archived.stage).toBe('ARCHIVED_REPORT');
      expect(sessions.findById(created.id)).toMatchObject({ stage: 'ARCHIVED_REPORT' });
      expect(archivedLessons).toEqual(['les_mem']);

      // 归档后再次进入课堂：必须新建会话，而不是复用归档行。
      const reopened = await service.getOrCreateSession('les_mem', 't1', 'cls_1');
      expect(reopened.id).not.toBe(created.id);
      expect(reopened.stage).toBe('PRE_CLASS_READY');
    } finally {
      emptyDb.close();
    }
  });
});
