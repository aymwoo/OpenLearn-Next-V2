import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { loadMigrationsFromDirectory, runMigrations } from '../../utils/migrate.js';
import {
  SqliteClassroomSessionRepository,
  type ClassroomSessionRepository,
  type ClassroomSessionRow,
  type ClassroomSessionLifecyclePatch,
  type CreateClassroomSessionInput,
} from '../classroom-session-repository.js';
import { ClassroomRuntimeService } from '../../services/classroom-runtime-service.js';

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
    return this.rows.get(id) ?? null;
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
