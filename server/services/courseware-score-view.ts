/**
 * 互动课件成绩统一视图（Issue IKYP8P 阶段 G）。
 *
 * 背景：同一个学生在课件上的成绩可能同时存在于两条链路：
 * - `courseware_attempt + submission_result`：LMS Bridge / SCORM / xAPI 的官方成绩；
 * - `learning_surface_attempts`：白板元素 / 学案块 / 活动挂载的 Surface 作答。
 *
 * 两条链路各有写入方，历史上有漂移风险。本模块提供一个**只读**统一视图：
 * - 以 `(coursewareUuid, studentId)` 为键合并；
 * - Surface 作答存在且带分时，以 Surface 为准（新模型优先）；Surface 的最终分取
 *   `score ?? auto_score`：教师手动覆盖分优先，否则用渲染器自动上报分（Issue IL02ND）；
 * - 同时返回 `hasSurfaceAttempt`，让 UI 能显式看到「两条链路是否一致」；
 * - 不改变任何写入路径，避免在未确认数据归属前破坏现有成绩。
 */
import type Database from 'better-sqlite3';
import { normalizeCompletionForDisplay } from '../../packages/courseware-adapters/completion.js';

export interface UnifiedCoursewareScoreRow {
  coursewareUuid: string;
  coursewareName: string;
  studentId: string;
  studentName: string;
  lessonId: string | null;
  /**
   * 该行成绩对应的 `courseware_attempt.id`（可能来自 Surface 行的 085 显式关联）。
   *
   * 逐题作答明细 `courseware_answer_details` 以 `(attempt_id, qid)` 为主键，
   * 因此教师端要在成绩浮层展开「选了哪个选项」时，必须先拿到这个 id 再读
   * `GET /api/courseware/attempts/:attemptId/answers`；为空表示该行没有可关联的
   * 旧链路 attempt（例如只有 Surface 自动分、且提交时没带 `coursewareAttemptId`）。
   */
  attemptId: string | null;
  score: number | null;
  completion: number | null;
  maxScore: number | null;
  status: string;
  /** 当前采用的主数据源 */
  source: 'learning-surface' | 'courseware-attempt';
  /** 是否存在同键的 Surface 作答（用于观察双写漂移） */
  hasSurfaceAttempt: boolean;
  updatedAt: number;
}

export interface UnifiedScoreViewOptions {
  coursewareUuid?: string;
  lessonId?: string;
  classId?: string;
  studentId?: string;
  /**
   * 旧链路（`courseware_attempt`，无 `lesson_id` 列）在带 `lessonId` 查询时的口径：
   * - `linked-only`（默认）：只计入被**同课节** Surface 作答显式关联（迁移 085）的 attempt。
   *   教师 / 管理员视图用这个口径，避免把别节课的历史成绩混进当前课节；
   * - `include-unattributed`：无法归属课节的 attempt 也计入。学生自读视图（服务端强制
   *   `studentId=自己`）用这个口径 —— 旧课件走不了 085 关联，宁可显示本人上一次提交，
   *   也不要让刚交完卷的学生看到「我还没有提交」。
   */
  legacyLessonScope?: 'linked-only' | 'include-unattributed';
  /** 返回条数上限，默认 2000 */
  limit?: number;
}

type AttemptRow = {
  attempt_id: string;
  courseware_uuid: string;
  courseware_name: string;
  student_id: string;
  student_name: string | null;
  /** 迁移 098 起由 access-token / adopt 写入；迁移前的老行可能为 NULL */
  lesson_id: string | null;
  score: number | null;
  completion: number | null;
  status: string;
  started_at: number;
};

type SurfaceAttemptRow = {
  student_id: string;
  lesson_id: string;
  /** 教师手动覆盖分，优先于自动分 */
  score: number | null;
  /** 渲染器自动上报分（submit / progress 写入）；大多数课件作答只有这一列 */
  auto_score: number | null;
  max_score: number | null;
  completion: number | null;
  status: string;
  updated_at: number;
  content_ref_json: string;
  courseware_attempt_id: string | null;
};

/** Surface 最终分：教师覆盖分优先，否则用自动分。与 courseware-service / learning-surface-summary 口径一致。 */
function surfaceScoreOf(row: SurfaceAttemptRow): number | null {
  return row.score ?? row.auto_score;
}

function parseCoursewareRef(contentRefJson: string | null): string | null {
  if (!contentRefJson) return null;
  try {
    const parsed = JSON.parse(contentRefJson) as { source?: { kind?: string; id?: string } };
    if (parsed?.source?.kind === 'courseware' && typeof parsed.source.id === 'string' && parsed.source.id) {
      return parsed.source.id;
    }
  } catch {
    /* 第三方渲染器的非法引用直接忽略 */
  }
  return null;
}

function keyOf(coursewareUuid: string, studentId: string): string {
  return `${coursewareUuid}::${studentId}`;
}

function classStudentIds(db: Database.Database, classId: string): Set<string> {
  try {
    const rows = db.prepare('SELECT student_id FROM class_students WHERE class_id = ?').all(classId) as Array<{
      student_id: string;
    }>;
    return new Set(rows.map((row) => row.student_id));
  } catch {
    return new Set();
  }
}

function hasTable(db: Database.Database, name: string): boolean {
  try {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  } catch {
    return false;
  }
}

function loadCoursewareAttempts(
  db: Database.Database,
  options: UnifiedScoreViewOptions,
  allowedStudentIds: Set<string> | null,
): AttemptRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (options.coursewareUuid) {
    where.push('cw.uuid = ?');
    args.push(options.coursewareUuid);
  }
  if (options.studentId) {
    where.push('a.student_id = ?');
    args.push(options.studentId);
  }
  if (options.lessonId) {
    // 课节归属有两个来源，按「谁更确定」排序：
    // 1. `courseware_attempt.lesson_id`（迁移 098 起由 access-token / adopt 直接写入，
    //    是作答时的真实课节）；
    // 2. 迁移 085 的 Surface 关联（`learning_surface_attempts.courseware_attempt_id`）
    //    —— 迁移 098 之前创建、还没被回填的旧行只能靠它。
    // 归属到**别的**课节的 attempt 一律不返回；两个来源都给不出课节的旧提交：
    // 教师端排除（避免把别节课成绩混进来），学生自读用 `include-unattributed` 保留
    // （否则旧课件上刚交完卷会显示「我还没有提交」）。
    const hasLinkTable = hasTable(db, 'learning_surface_attempts');
    const clauses = ['a.lesson_id = ?'];
    const clauseArgs: unknown[] = [options.lessonId];
    if (hasLinkTable) {
      clauses.push(
        `a.id IN (SELECT sa_link.courseware_attempt_id
                    FROM learning_surface_attempts sa_link
                   WHERE sa_link.courseware_attempt_id IS NOT NULL
                     AND sa_link.lesson_id = ?
                     AND sa_link.is_preview = 0)`,
      );
      clauseArgs.push(options.lessonId);
    }
    if (options.legacyLessonScope === 'include-unattributed') clauses.push('a.lesson_id IS NULL');
    where.push(`(${clauses.join(' OR ')})`);
    args.push(...clauseArgs);
  }
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  try {
    const rows = db
      .prepare(
        `SELECT cw.uuid AS courseware_uuid, cw.name AS courseware_name,
                a.id AS attempt_id, a.student_id, a.status, a.started_at, a.lesson_id,
                s.name AS student_name,
                r.score, r.completion
           FROM courseware_attempt a
           JOIN courseware cw ON a.courseware_id = cw.id
           LEFT JOIN students s ON s.id = a.student_id
           LEFT JOIN submission_result r ON r.attempt_id = a.id
           ${whereSql}
          ORDER BY a.started_at DESC
          LIMIT ?`,
      )
      .all(...args, options.limit ?? 2000) as AttemptRow[];
    return allowedStudentIds ? rows.filter((row) => allowedStudentIds.has(row.student_id)) : rows;
  } catch {
    return [];
  }
}

function loadSurfaceAttempts(
  db: Database.Database,
  options: UnifiedScoreViewOptions,
  allowedStudentIds: Set<string> | null,
): SurfaceAttemptRow[] {
  const where: string[] = ['sa.is_preview = 0'];
  const args: unknown[] = [];
  if (options.lessonId) {
    where.push('sa.lesson_id = ?');
    args.push(options.lessonId);
  }
  if (options.studentId) {
    where.push('sa.student_id = ?');
    args.push(options.studentId);
  }
  try {
    const rows = db
      .prepare(
        `SELECT sa.student_id, sa.lesson_id, sa.score, sa.auto_score, sa.max_score, sa.completion,
                sa.status, sa.updated_at, sa.courseware_attempt_id, s.content_ref_json
           FROM learning_surface_attempts sa
           JOIN learning_surfaces s ON s.id = sa.surface_id
          WHERE ${where.join(' AND ')}
          ORDER BY sa.updated_at DESC
          LIMIT ?`,
      )
      .all(...args, options.limit ?? 2000) as SurfaceAttemptRow[];
    const filtered = allowedStudentIds ? rows.filter((row) => allowedStudentIds.has(row.student_id)) : rows;
    // 只保留课件型 Surface（source.kind === 'courseware'）
    return filtered.filter((row) => parseCoursewareRef(row.content_ref_json) !== null);
  } catch {
    // learning_surface_attempts 尚未迁移 / 测试库无该表：静默降级
    return [];
  }
}

/**
 * 构建统一成绩视图。
 *
 * 合并规则：先放 courseware_attempt，再用 Surface 作答覆盖同键行；
 * Surface 没有分数（教师分与自动分都为空）时保留 courseware 分数，但仍标记 hasSurfaceAttempt。
 */
export function buildCoursewareScoreView(
  db: Database.Database,
  options: UnifiedScoreViewOptions = {},
): UnifiedCoursewareScoreRow[] {
  const allowedStudentIds = options.classId ? classStudentIds(db, options.classId) : null;
  if (allowedStudentIds && allowedStudentIds.size === 0) return [];

  const merged = new Map<string, UnifiedCoursewareScoreRow>();
  /** courseware_attempt.id → 合并键与课件 uuid，优先于按 (课件, 学生) 推测。 */
  const attemptIdKey = new Map<string, { key: string; coursewareUuid: string }>();

  for (const row of loadCoursewareAttempts(db, options, allowedStudentIds)) {
    const key = keyOf(row.courseware_uuid, row.student_id);
    attemptIdKey.set(row.attempt_id, { key, coursewareUuid: row.courseware_uuid });
    merged.set(key, {
      coursewareUuid: row.courseware_uuid,
      coursewareName: row.courseware_name,
      studentId: row.student_id,
      studentName: row.student_name || row.student_id,
      lessonId: row.lesson_id || null,
      attemptId: row.attempt_id,
      score: row.score === null ? null : Number(row.score),
      completion: row.completion === null ? null : normalizeCompletionForDisplay(row.completion),
      maxScore: null,
      status: row.status,
      source: 'courseware-attempt',
      hasSurfaceAttempt: false,
      updatedAt: row.started_at,
    });
  }

  const surfaceRows = loadSurfaceAttempts(db, options, allowedStudentIds);
  // courseware_attempt 列表可能被 limit / uuid 条件截断；对带显式关联的行按 id 补查，
  // 保证 085 的 attemptId 关联在分页/过滤下仍然生效。
  const unresolvedIds = [
    ...new Set(
      surfaceRows
        .filter((row) => row.courseware_attempt_id && !attemptIdKey.has(row.courseware_attempt_id))
        .map((row) => row.courseware_attempt_id as string),
    ),
  ];
  if (unresolvedIds.length > 0) {
    try {
      const placeholders = unresolvedIds.map(() => '?').join(',');
      const resolved = db
        .prepare(
          `SELECT a.id AS attempt_id, cw.uuid AS courseware_uuid, a.student_id
             FROM courseware_attempt a
             JOIN courseware cw ON a.courseware_id = cw.id
            WHERE a.id IN (${placeholders})`,
        )
        .all(...unresolvedIds) as Array<{ attempt_id: string; courseware_uuid: string; student_id: string }>;
      const surfaceStudentByAttempt = new Map(
        surfaceRows
          .filter((row) => row.courseware_attempt_id)
          .map((row) => [row.courseware_attempt_id as string, row.student_id]),
      );
      for (const row of resolved) {
        // 学生不匹配或不在班级范围内时不建立关联，维持原有 (课件, 学生) 回退。
        if (surfaceStudentByAttempt.get(row.attempt_id) !== row.student_id) continue;
        if (allowedStudentIds && !allowedStudentIds.has(row.student_id)) continue;
        attemptIdKey.set(row.attempt_id, {
          key: keyOf(row.courseware_uuid, row.student_id),
          coursewareUuid: row.courseware_uuid,
        });
      }
    } catch {
      // 补查失败：维持现有回退逻辑
    }
  }

  for (const row of surfaceRows) {
    const coursewareUuid = parseCoursewareRef(row.content_ref_json);
    if (!coursewareUuid) continue;
    // 有显式关联时优先按 attemptId 命中同一条作答；否则回退到 (课件, 学生)。
    const linked = row.courseware_attempt_id ? attemptIdKey.get(row.courseware_attempt_id) : undefined;
    const key = linked?.key ?? keyOf(coursewareUuid, row.student_id);
    // 关联键指向的课件才是权威来源：Surface 内容引用过期/改名时仍能归到正确课件。
    const effectiveUuid = linked?.coursewareUuid ?? coursewareUuid;
    if (options.coursewareUuid && effectiveUuid !== options.coursewareUuid) continue;
    const existing = merged.get(key);
    const rawScore = surfaceScoreOf(row);
    const surfaceScore = rawScore === null ? null : Number(rawScore);
    const surfaceCompletion = row.completion === null ? null : normalizeCompletionForDisplay(row.completion);
    if (!existing) {
      // 只有 Surface 作答、没有 courseware_attempt 的学生也要出现在视图里
      merged.set(key, {
        coursewareUuid: effectiveUuid,
        coursewareName: effectiveUuid,
        studentId: row.student_id,
        studentName: row.student_id,
        lessonId: row.lesson_id || null,
        attemptId: row.courseware_attempt_id || null,
        score: surfaceScore,
        completion: surfaceCompletion,
        maxScore: row.max_score === null ? null : Number(row.max_score),
        status: row.status,
        source: 'learning-surface',
        hasSurfaceAttempt: true,
        updatedAt: row.updated_at,
      });
      continue;
    }

    merged.set(key, {
      ...existing,
      lessonId: row.lesson_id || existing.lessonId,
      // 明细跟着成绩走：Surface 兜底到旧分时展示旧 attempt 的明细，
      // Surface 有分时展示它显式关联的那次 attempt 的明细。
      attemptId:
        surfaceScore !== null
          ? row.courseware_attempt_id || existing.attemptId
          : existing.attemptId || row.courseware_attempt_id,
      // Surface 是新模型：教师覆盖分优先、否则自动分；两者都无时保留旧链路分数
      score: surfaceScore !== null ? surfaceScore : existing.score,
      completion: surfaceCompletion !== null ? surfaceCompletion : existing.completion,
      maxScore: row.max_score === null ? existing.maxScore : Number(row.max_score),
      status: surfaceScore !== null ? row.status : existing.status,
      source: surfaceScore !== null ? 'learning-surface' : existing.source,
      hasSurfaceAttempt: true,
      updatedAt: Math.max(existing.updatedAt, row.updated_at),
    });
  }

  return [...merged.values()].sort(
    (a, b) => a.coursewareName.localeCompare(b.coursewareName) || a.studentName.localeCompare(b.studentName),
  );
}
