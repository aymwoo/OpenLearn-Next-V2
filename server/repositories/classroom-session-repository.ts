import type Database from 'better-sqlite3';

/**
 * `classroom_sessions` 仓储（P5-5 Repository 试点）。
 *
 * ## 为什么只做这一张表
 *
 * 分层的价值不在「把所有 `db.prepare` 搬个家」，而在**验证一条链路**：
 * 服务只依赖仓储接口 → 仓储独占该表的 SQL → 单测可以注入内存实现而不建库。
 * 试点选 `classroom_sessions` 是因为它的读写都集中在 `ClassroomRuntimeService`
 * （P1 已把归档/级联删除下沉到服务），边界最干净。
 *
 * `ClassroomSessionService` 的只读 SQL 暂不迁移 —— 那是下一阶段的事，
 * 一次性铺开会让这次改动失去「可回退」的边界（见计划 D-6）。
 *
 * ## 约定
 *
 * - 只允许本文件出现 `classroom_sessions` 的 SQL（`ClassroomRuntimeService` 内已清零）；
 * - 行结构随迁移增长，读取侧保留索引签名，避免每加一列就改类型；
 * - 事务边界留在服务层：仓储方法都是单语句，可被服务的 `db.transaction` 包住。
 */

export interface ClassroomSessionRow {
  id: string;
  lesson_id: string;
  class_id: string | null;
  stage: string;
  created_at: number;
  started_at?: number | null;
  ended_at?: number | null;
  /** 会话级设置 JSON（课堂设置、开卷状态等），调用方自行解析。 */
  settings_json?: string | null;
  [column: string]: unknown;
}

export interface CreateClassroomSessionInput {
  id: string;
  lessonId: string;
  classId: string | null;
  teacherId: string;
  checkinCode: string;
  createdAt: number;
  /** 学年归属；`deriveAcademicYear` 在跨年边界可能返回 null，列本身可空。 */
  academicYear: string | null;
}

export interface ClassroomSessionLifecyclePatch {
  stage: string;
  /** `coalesce(?, class_id)` 语义：传 null 表示保留原班级 */
  classId: string | null;
  startedAt: number | null;
  endedAt: number | null;
}

export interface ClassroomSessionRepository {
  /** 该课节最新会话（不限阶段）。 */
  findLatest(lessonId: string): ClassroomSessionRow | null;
  /** 该课节最新会话的阶段；无会话时返回 null。 */
  findLatestStage(lessonId: string): string | null;
  /** 该课节最新「非归档」会话（归档阶段由调用方传入）。 */
  findLatestActive(lessonId: string, archivedStage: string): ClassroomSessionRow | null;
  findById(id: string): ClassroomSessionRow | null;
  create(input: CreateClassroomSessionInput): void;
  updateClassId(id: string, classId: string): void;
  updateLifecycle(id: string, patch: ClassroomSessionLifecyclePatch): void;
  setStageAndEndedAt(id: string, stage: string, endedAt: number): void;
  /** 物理删除单行，返回删除行数（0 = 已被并发删除）。 */
  deleteById(id: string): number;
}

export class SqliteClassroomSessionRepository implements ClassroomSessionRepository {
  constructor(private readonly db: Database.Database) {}

  findLatest(lessonId: string): ClassroomSessionRow | null {
    return (
      (this.db
        .prepare('SELECT * FROM classroom_sessions WHERE lesson_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(lessonId) as ClassroomSessionRow | undefined) ?? null
    );
  }

  findLatestStage(lessonId: string): string | null {
    const row = this.db
      .prepare('SELECT stage FROM classroom_sessions WHERE lesson_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(lessonId) as { stage: string } | undefined;
    return row?.stage ?? null;
  }

  findLatestActive(lessonId: string, archivedStage: string): ClassroomSessionRow | null {
    return (
      (this.db
        .prepare('SELECT * FROM classroom_sessions WHERE lesson_id = ? AND stage != ? ORDER BY created_at DESC LIMIT 1')
        .get(lessonId, archivedStage) as ClassroomSessionRow | undefined) ?? null
    );
  }

  findById(id: string): ClassroomSessionRow | null {
    return (
      (this.db.prepare('SELECT * FROM classroom_sessions WHERE id = ?').get(id) as ClassroomSessionRow | undefined) ??
      null
    );
  }

  create(input: CreateClassroomSessionInput): void {
    this.db
      .prepare(
        `
        INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, stage, checkin_code, created_at, academic_year)
        VALUES (?, ?, ?, ?, 'PRE_CLASS_READY', ?, ?, ?)
      `,
      )
      .run(
        input.id,
        input.lessonId,
        input.classId,
        input.teacherId,
        input.checkinCode,
        input.createdAt,
        input.academicYear,
      );
  }

  updateClassId(id: string, classId: string): void {
    this.db.prepare('UPDATE classroom_sessions SET class_id = ? WHERE id = ?').run(classId, id);
  }

  updateLifecycle(id: string, patch: ClassroomSessionLifecyclePatch): void {
    this.db
      .prepare(
        `
        UPDATE classroom_sessions
        SET stage = ?, class_id = coalesce(?, class_id), started_at = ?, ended_at = ?
        WHERE id = ?
      `,
      )
      .run(patch.stage, patch.classId, patch.startedAt, patch.endedAt, id);
  }

  setStageAndEndedAt(id: string, stage: string, endedAt: number): void {
    this.db.prepare('UPDATE classroom_sessions SET stage = ?, ended_at = ? WHERE id = ?').run(stage, endedAt, id);
  }

  deleteById(id: string): number {
    return this.db.prepare('DELETE FROM classroom_sessions WHERE id = ?').run(id).changes;
  }
}
