import type Database from 'better-sqlite3';

/**
 * `classroom_sessions` 仓储（P5-5 Repository 试点）。
 *
 * ## 为什么只做这一张表
 *
 * 分层的价值不在「把所有 `db.prepare` 搬个家」，而在**验证一条链路**：
 * 服务只依赖仓储接口 → 仓储独占该表的 SQL → 单测可以注入内存实现而不建库。
 * 试点从 `ClassroomRuntimeService`（P1 已把归档/级联删除下沉到服务）开始，
 * 随后把 `ClassroomSessionService` 的只读查询与视图状态写入也收口到这里
 * （列表 / 活跃会话 / 会话现场 / 学生当前课堂 / viewState 原子写）。
 *
 * ## 约定
 *
 * - `classroom_sessions` 的 SQL 只允许出现在本文件：两个服务都不再持有该表 SQL；
 * - 归属裁剪片段由服务层的 `buildSessionOwnershipClause` 生成（别名固定 `cs`），
 *   仓储只负责拼进 WHERE —— 授权口径仍由服务层决定；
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

/** 列表查询条件。筛选语义（stage 优先于 status、 LIKE 搜索等）留在仓储内。 */
export interface ClassroomSessionListQuery {
  classId?: string | null;
  lessonId?: string | null;
  stage?: string | null;
  status?: 'active' | 'archived' | null;
  search?: string | null;
  /** 已由服务层 `normalizeAcademicYear` 归一化；null / 空 = 不过滤。 */
  academicYear?: string | null;
  /** 归档阶段常量，由调用方传入（避免仓储反向依赖服务层）。 */
  archivedStage: string;
  /**
   * 非管理员归属裁剪片段（`buildSessionOwnershipClause` 生成，别名固定 `cs`）。
   * 授权口径属于服务层，仓储只负责把它拼进 WHERE。
   */
  ownership: { clause: string | null; params: string[] };
  limit: number;
  offset: number;
}

/** 会话列表行：`classroom_sessions` LEFT JOIN lessons / classes 的显式投影。 */
export interface ClassroomSessionListRow {
  id: string;
  lesson_id: string;
  class_id: string | null;
  teacher_id: string | null;
  stage: string;
  current_segment_id: string | null;
  checkin_code: string | null;
  focus_mode: number | boolean;
  started_at: number | null;
  ended_at: number | null;
  created_at: number;
  teaching_mode_id: string | null;
  academic_year: string | null;
  lesson_title: string | null;
  class_name: string | null;
}

/** 活跃会话行：显式投影，不下发 checkin_code / settings_json（Issue #241）。 */
export interface ClassroomSessionActiveRow {
  id: string;
  lesson_id: string;
  class_id: string | null;
  teacher_id: string | null;
  stage: string;
  current_segment_id: string | null;
  focus_mode: number | boolean;
  started_at: number | null;
  ended_at: number | null;
  created_at: number;
  teaching_mode_id: string | null;
  academic_year: string | null;
  lesson_title: string | null;
  class_name: string | null;
}

/** 学生端「当前可进入的课堂」投影。 */
export interface ClassroomStudentActiveRow {
  session_id: string;
  lesson_id: string;
  class_id: string;
  stage: string;
  started_at: number | null;
  created_at: number;
  lesson_title: string | null;
  class_name: string | null;
}

export interface ClassroomSessionRepository {
  /** 该课节最新会话（不限阶段）。 */
  findLatest(lessonId: string): ClassroomSessionRow | null;
  /** 该课节最新会话的阶段；无会话时返回 null。 */
  findLatestStage(lessonId: string): string | null;
  /** 该课节最新「非归档」会话（归档阶段由调用方传入）。 */
  findLatestActive(lessonId: string, archivedStage: string): ClassroomSessionRow | null;
  findById(id: string): ClassroomSessionRow | null;
  /** 分页列表 + 总数（同一份 WHERE，避免 count 与 rows 条件漂移）。 */
  listPage(query: ClassroomSessionListQuery): { total: number; rows: ClassroomSessionListRow[] };
  /** 最近活跃会话（排除归档阶段），显式投影。 */
  listActive(query: {
    archivedStage: string;
    ownership: { clause: string | null; params: string[] };
    limit: number;
  }): ClassroomSessionActiveRow[];
  /** 学生当前可进入的课堂：优先授课/收尾阶段，其次其他非归档阶段。 */
  findStudentActive(studentId: string, archivedStage: string): ClassroomStudentActiveRow | null;
  create(input: CreateClassroomSessionInput): void;
  updateClassId(id: string, classId: string): void;
  updateLifecycle(id: string, patch: ClassroomSessionLifecyclePatch): void;
  setStageAndEndedAt(id: string, stage: string, endedAt: number): void;
  /** 视图状态：`settings_json.viewState.currentPage` 原子写（json_set）。 */
  setViewStatePage(id: string, page: number): void;
  /** 视图状态：教学光标所在环节（独立列）。 */
  setCurrentSegmentId(id: string, segmentId: string | null): void;
  /** 视图状态：学案活动指针 `settings_json.viewState.activeActivityId`。 */
  setViewStateActivity(id: string, activityId: string | null): void;
  /** 视图状态：开放状态 `settings_json.viewState.openState`（以 JSON 值写入，不是字符串）。 */
  setViewStateOpenState(id: string, openStateJson: string): void;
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

  listPage(query: ClassroomSessionListQuery): { total: number; rows: ClassroomSessionListRow[] } {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (query.classId && query.classId.trim()) {
      conditions.push('cs.class_id = ?');
      params.push(query.classId.trim());
    }
    if (query.lessonId && query.lessonId.trim()) {
      conditions.push('cs.lesson_id = ?');
      params.push(query.lessonId.trim());
    }

    // stage 优先于 status（历史口径：显式阶段筛选时忽略 active/archived）。
    const stage = query.stage && query.stage !== 'all' ? query.stage.trim() : '';
    if (stage) {
      conditions.push('cs.stage = ?');
      params.push(stage);
    } else if (query.status === 'active') {
      conditions.push('cs.stage != ?');
      params.push(query.archivedStage);
    } else if (query.status === 'archived') {
      conditions.push('cs.stage = ?');
      params.push(query.archivedStage);
    }

    if (query.search && query.search.trim()) {
      const keyword = `%${query.search.trim()}%`;
      conditions.push('(l.title LIKE ? OR c.name LIKE ? OR cs.id LIKE ?)');
      params.push(keyword, keyword, keyword);
    }

    if (query.academicYear && query.academicYear.trim()) {
      conditions.push('cs.academic_year = ?');
      params.push(query.academicYear.trim());
    }

    if (query.ownership.clause) {
      conditions.push(query.ownership.clause);
      params.push(...query.ownership.params);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const totalRow = this.db
      .prepare(
        `SELECT COUNT(*) AS total
           FROM classroom_sessions cs
           LEFT JOIN lessons l ON cs.lesson_id = l.id
           LEFT JOIN classes c ON cs.class_id = c.id
           ${whereClause}`,
      )
      .get(...params) as { total: number } | undefined;

    const rows = this.db
      .prepare(
        `SELECT
            cs.id,
            cs.lesson_id,
            cs.class_id,
            cs.teacher_id,
            cs.stage,
            cs.current_segment_id,
            cs.checkin_code,
            cs.focus_mode,
            cs.started_at,
            cs.ended_at,
            cs.created_at,
            cs.teaching_mode_id,
            cs.academic_year,
            l.title AS lesson_title,
            c.name AS class_name
          FROM classroom_sessions cs
          LEFT JOIN lessons l ON cs.lesson_id = l.id
          LEFT JOIN classes c ON cs.class_id = c.id
          ${whereClause}
          ORDER BY cs.created_at DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as ClassroomSessionListRow[];

    return { total: totalRow?.total ?? 0, rows };
  }

  listActive(query: {
    archivedStage: string;
    ownership: { clause: string | null; params: string[] };
    limit: number;
  }): ClassroomSessionActiveRow[] {
    const conditions: string[] = ['cs.stage != ?'];
    const params: (string | number)[] = [query.archivedStage];

    if (query.ownership.clause) {
      conditions.push(query.ownership.clause);
      params.push(...query.ownership.params);
    }

    return this.db
      .prepare(
        `SELECT
            cs.id,
            cs.lesson_id,
            cs.class_id,
            cs.teacher_id,
            cs.stage,
            cs.current_segment_id,
            cs.focus_mode,
            cs.started_at,
            cs.ended_at,
            cs.created_at,
            cs.teaching_mode_id,
            cs.academic_year,
            l.title AS lesson_title,
            c.name AS class_name
          FROM classroom_sessions cs
          LEFT JOIN lessons l ON cs.lesson_id = l.id
          LEFT JOIN classes c ON cs.class_id = c.id
          WHERE ${conditions.join(' AND ')}
          ORDER BY cs.created_at DESC
          LIMIT ?`,
      )
      .all(...params, query.limit) as ClassroomSessionActiveRow[];
  }

  findStudentActive(studentId: string, archivedStage: string): ClassroomStudentActiveRow | null {
    const row = this.db
      .prepare(
        `SELECT cs.id AS session_id, cs.lesson_id, cs.class_id, cs.stage, cs.started_at, cs.created_at,
                l.title AS lesson_title, c.name AS class_name
           FROM classroom_sessions cs
           INNER JOIN class_students cst ON cst.class_id = cs.class_id
           LEFT JOIN lessons l ON l.id = cs.lesson_id
           LEFT JOIN classes c ON c.id = cs.class_id
          WHERE cst.student_id = ? AND cs.stage != ?
          ORDER BY
            CASE WHEN cs.stage IN ('IN_CLASS_TEACHING', 'WRAP_UP_EXIT_TICKET') THEN 0 ELSE 1 END,
            cs.created_at DESC
          LIMIT 1`,
      )
      .get(studentId, archivedStage) as ClassroomStudentActiveRow | undefined;
    return row ?? null;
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

  setViewStatePage(id: string, page: number): void {
    this.db
      .prepare(
        `UPDATE classroom_sessions
            SET settings_json = json_set(coalesce(settings_json, '{}'), '$.viewState.currentPage', ?)
          WHERE id = ?`,
      )
      .run(page, id);
  }

  setCurrentSegmentId(id: string, segmentId: string | null): void {
    this.db.prepare('UPDATE classroom_sessions SET current_segment_id = ? WHERE id = ?').run(segmentId, id);
  }

  setViewStateActivity(id: string, activityId: string | null): void {
    this.db
      .prepare(
        `UPDATE classroom_sessions
            SET settings_json = json_set(coalesce(settings_json, '{}'), '$.viewState.activeActivityId', ?)
          WHERE id = ?`,
      )
      .run(activityId, id);
  }

  setViewStateOpenState(id: string, openStateJson: string): void {
    this.db
      .prepare(
        `UPDATE classroom_sessions
            SET settings_json = json_set(coalesce(settings_json, '{}'), '$.viewState.openState', json(?))
          WHERE id = ?`,
      )
      .run(openStateJson, id);
  }

  deleteById(id: string): number {
    return this.db.prepare('DELETE FROM classroom_sessions WHERE id = ?').run(id).changes;
  }
}
