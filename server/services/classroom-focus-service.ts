/**
 * 课堂专注度 · 学生端焦点离开事件（Issue IL7FHS）。
 *
 * ## 与考试模式 proctor 的区别
 *
 * v0.7.0 的考试防作弊把切屏 / 失焦**计数**写进 `assessment_attempts.proctor_json`，
 * 只服务考试、只保留计数。本模块服务的是常态课堂：
 *
 * - 记录**区间**而不是计数：一行 = 一次离开（occurred_at）到返回（returned_at）；
 * - 记录在独立表 `classroom_focus_events`，可按课节 / 班级 / 学生跨课节聚合；
 * - 只在真实课堂会话（`classroom_sessions.stage = IN_CLASS_TEACHING`）期间采集，
 *   课前准备、结课通票、简报三个阶段一律拒收 —— 这是「不常态采集」的硬门禁，
 *   放在服务端而不是客户端（客户端条件随时可被绕过）。
 *
 * ## 最小化采集
 *
 * 只存事件类型 + 时间戳 + 归属（学生 / 课节 / 班级 / 会话），
 * **不存**按键、鼠标、页面标题、URL、截图或任何可还原屏幕内容的字段。
 * 隐私告知文案由本模块的 {@link FOCUS_PRIVACY_NOTICE} 统一提供，客户端与学生端
 * `focus-tracking` 接口共用同一份，避免两处各写一遍而漂移。
 *
 * ## 为什么 blur 与 visibilitychange 要合并
 *
 * 切换标签页时浏览器会**同时**派发 `blur` 与 `visibilitychange`，两个都上报就会
 * 把一次离开记成两次。服务端用「同一学生已有一条未返回的区间，且新事件发生在
 * 去重窗口内」判定为同一次离开，直接丢弃后来的那条（不作数据合并猜测）。
 */
import type Database from 'better-sqlite3';
import { randomId } from '../utils/id.js';

/** 允许落库的离开事件类型（与 issue 约定一致）。 */
export const FOCUS_EVENT_TYPES = ['blur', 'visibilitychange', 'pagehide'] as const;

export type FocusEventType = (typeof FOCUS_EVENT_TYPES)[number];

/** 上报动作：三种「离开」+ 一种「返回」控制动作（`return` 不落库，只收口开区间）。 */
export type FocusEventAction = FocusEventType | 'return';

/** 采集开放阶段：只有授课中的课堂会话才算「真实上课期间」。 */
export const FOCUS_COLLECTION_STAGE = 'IN_CLASS_TEACHING';

/**
 * 同一次离开的多事件合并窗口。
 *
 * 浏览器切标签页的 blur / visibilitychange 实测间隔在毫秒级；取 1.5s 既覆盖
 * 慢设备的派发延迟，又不会把「1 秒内切走又切回」之外的两次独立离开并掉。
 */
const DEDUPE_WINDOW_MS = 1500;

/** 客户端时钟最多允许超前服务端 5 分钟（防止伪造未来时间），超出则用服务端时间。 */
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

/** 单次离开的时长上限（6 小时）：超过视为跨会话脏数据，duration 置空而不是写臆造值。 */
const MAX_AWAY_MS = 6 * 60 * 60 * 1000;

/** 单次快照最多返回的学生数（聚合面不需要更长列表，也避免大班课堂响应体膨胀）。 */
const MAX_SUMMARY_STUDENTS = 200;

/**
 * 隐私告知文案（学生端与学生可见接口共用）。
 *
 * 只描述「记录什么 / 用来做什么 / 什么时候不记录」，不承诺法规条款，
 * 避免把平台文案写成法务承诺。
 */
export const FOCUS_PRIVACY_NOTICE = {
  zh: '本节课会记录你切换到其他窗口或最小化浏览器的离开与返回时间，仅用于课堂学情分析，不记录屏幕内容。',
  en: 'This lesson records when you switch away from or minimise the browser and when you return. It is used only for classroom analytics and never captures screen content.',
} as const;

export const FOCUS_RETENTION_NOTE = {
  zh: '记录随本节课堂数据一同保留，随课节数据清理策略一并删除。',
  en: 'Records stay with this lesson’s classroom data and are removed by the same lesson data cleanup policy.',
} as const;

export interface FocusSessionRow {
  id: string;
  lesson_id: string;
  class_id: string | null;
  stage: string;
}

export interface FocusEventRow {
  id: string;
  session_id: string;
  lesson_id: string;
  class_id: string | null;
  student_id: string;
  student_name: string | null;
  event_type: string;
  occurred_at: number;
  returned_at: number | null;
  duration_ms: number | null;
  created_at: number;
}

export type RecordFocusRejectReason =
  'INVALID_EVENT_TYPE' | 'NOT_IN_CLASS' | 'NO_OPEN_EVENT' | 'DUPLICATE' | 'INVALID_TIMESTAMP';

export interface RecordFocusEventInput {
  lessonId: string;
  studentId: string;
  studentName?: string | null;
  eventType: FocusEventAction;
  /** 客户端事件时间戳（毫秒）。缺省/非法/超前过多时用服务端时间。 */
  occurredAt?: number | null;
}

export interface RecordFocusEventResult {
  accepted: boolean;
  reason?: RecordFocusRejectReason;
  sessionId?: string;
  eventId?: string | null;
  eventType?: FocusEventType;
  occurredAt?: number;
  returnedAt?: number | null;
  durationMs?: number | null;
  /** 该学生本节累计离开时长（含本次已收口的区间）。 */
  studentAwayMs?: number;
}

export interface FocusStudentSummary {
  studentId: string;
  studentName: string | null;
  eventCount: number;
  awayMs: number;
  longestAwayMs: number;
  lastLeftAt: number;
  lastReturnedAt: number | null;
  /** true = 最后一次离开后尚未返回。 */
  pendingReturn: boolean;
}

export interface FocusLessonSummary {
  lessonId: string;
  sessionId: string | null;
  classId: string | null;
  stage: string | null;
  /** 当前是否处于采集阶段（前端据此决定是否挂监听）。 */
  collectionEnabled: boolean;
  totals: {
    eventCount: number;
    studentCount: number;
    awayMs: number;
    pendingReturnCount: number;
    byType: Record<FocusEventType, number>;
  };
  students: FocusStudentSummary[];
  updatedAt: number;
}

export type FocusSemesterGroupBy = 'student' | 'class' | 'lesson';

export interface FocusSemesterQuery {
  /** 学年（如 `2026-2027`）；空 = 不过滤。 */
  academicYear?: string | null;
  classId?: string | null;
  studentId?: string | null;
  lessonId?: string | null;
  /** 毫秒时间戳下界（含）。 */
  from?: number | null;
  /** 毫秒时间戳上界（含）。 */
  to?: number | null;
  groupBy?: FocusSemesterGroupBy;
  limit?: number;
  /**
   * 非管理员可访问的班级集合（服务端用 `accessibleClassIds` 生成）；
   * `null` = 管理员不限制；空数组 = 没有任何可见班级（返回空结果）。
   */
  allowedClassIds?: string[] | null;
}

export interface FocusSemesterGroupRow {
  key: string;
  groupBy: FocusSemesterGroupBy;
  studentId?: string | null;
  studentName?: string | null;
  classId?: string | null;
  className?: string | null;
  lessonId?: string | null;
  lessonTitle?: string | null;
  sessionCount: number;
  eventCount: number;
  studentCount: number;
  awayMs: number;
  longestAwayMs: number;
  pendingReturnCount: number;
  lastOccurredAt: number | null;
}

export interface FocusSemesterSummary {
  groupBy: FocusSemesterGroupBy;
  filters: {
    academicYear: string | null;
    classId: string | null;
    studentId: string | null;
    lessonId: string | null;
    from: number | null;
    to: number | null;
  };
  totals: {
    sessionCount: number;
    eventCount: number;
    studentCount: number;
    awayMs: number;
    pendingReturnCount: number;
  };
  groups: FocusSemesterGroupRow[];
}

export function normalizeEventType(raw: unknown): FocusEventAction | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (value === 'return') return 'return';
  return (FOCUS_EVENT_TYPES as readonly string[]).includes(value) ? (value as FocusEventType) : null;
}

/**
 * 服务端裁决客户端时间戳：
 * - 非有限数 / 负数 → 用服务端时间；
 * - 超前服务端超过 {@link MAX_FUTURE_SKEW_MS} → 视为伪造，用服务端时间；
 * - 其余原样采用（客户端时钟略慢于服务端是正常情况）。
 */
function resolveOccurredAt(raw: number | null | undefined, now: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return now;
  if (raw > now + MAX_FUTURE_SKEW_MS) return now;
  return Math.floor(raw);
}

export class ClassroomFocusService {
  constructor(private readonly db: Database.Database) {}

  /** 该课节当前处于「授课中」的会话；没有则返回 null（= 不采集）。 */
  findTeachingSession(lessonId: string): FocusSessionRow | null {
    if (!lessonId) return null;
    const row = this.db
      .prepare(
        `SELECT id, lesson_id, class_id, stage
           FROM classroom_sessions
          WHERE lesson_id = ? AND stage = ?
          ORDER BY created_at DESC
          LIMIT 1`,
      )
      .get(lessonId, FOCUS_COLLECTION_STAGE) as FocusSessionRow | undefined;
    return row ?? null;
  }

  /** 该课节最新会话（不限阶段），用于报告读取与追踪开关判定。 */
  findLatestSession(lessonId: string): FocusSessionRow | null {
    if (!lessonId) return null;
    const row = this.db
      .prepare(
        `SELECT id, lesson_id, class_id, stage
           FROM classroom_sessions
          WHERE lesson_id = ?
          ORDER BY created_at DESC
          LIMIT 1`,
      )
      .get(lessonId) as FocusSessionRow | undefined;
    return row ?? null;
  }

  /**
   * 记录一次焦点离开 / 返回。
   *
   * - `eventType` 为三种离开类型时：开一条新区间（若已有未返回区间，先按本次时间收口，
   *   说明学生返回后又离开了）；
   * - `eventType` 为 `return` 时：收口当前未返回区间，写入 returned_at / duration_ms。
   */
  recordEvent(input: RecordFocusEventInput, now: number = Date.now()): RecordFocusEventResult {
    const action = normalizeEventType(input.eventType);
    if (!action) return { accepted: false, reason: 'INVALID_EVENT_TYPE' };

    const lessonId = typeof input.lessonId === 'string' ? input.lessonId.trim() : '';
    const studentId = typeof input.studentId === 'string' ? input.studentId.trim() : '';
    if (!lessonId || !studentId) return { accepted: false, reason: 'INVALID_EVENT_TYPE' };

    const session = this.findTeachingSession(lessonId);
    if (!session) return { accepted: false, reason: 'NOT_IN_CLASS' };

    const occurredAt = resolveOccurredAt(input.occurredAt, now);
    const open = this.findOpenEvent(session.id, studentId);

    if (action === 'return') {
      if (!open) return { accepted: false, reason: 'NO_OPEN_EVENT', sessionId: session.id };
      const returnedAt = Math.max(occurredAt, open.occurred_at);
      const gap = returnedAt - open.occurred_at;
      const durationMs = gap > MAX_AWAY_MS ? null : gap;
      this.db
        .prepare('UPDATE classroom_focus_events SET returned_at = ?, duration_ms = ? WHERE id = ?')
        .run(returnedAt, durationMs, open.id);
      return {
        accepted: true,
        sessionId: session.id,
        eventId: open.id,
        eventType: open.event_type as FocusEventType,
        occurredAt: open.occurred_at,
        returnedAt,
        durationMs,
        studentAwayMs: this.sumStudentAwayMs(session.id, studentId),
      };
    }

    if (open) {
      if (occurredAt - open.occurred_at <= DEDUPE_WINDOW_MS) {
        // 同一次离开的第二个事件（blur + visibilitychange 伴生）：不重复落库。
        return {
          accepted: false,
          reason: 'DUPLICATE',
          sessionId: session.id,
          eventId: open.id,
          eventType: open.event_type as FocusEventType,
          occurredAt: open.occurred_at,
          returnedAt: null,
          durationMs: null,
        };
      }
      // 上一次离开没有返回事件（例如后台标签页里再次失焦）：按本次时间收口。
      const gap = occurredAt - open.occurred_at;
      this.db
        .prepare('UPDATE classroom_focus_events SET returned_at = ?, duration_ms = ? WHERE id = ?')
        .run(occurredAt, gap > MAX_AWAY_MS ? null : gap, open.id);
    }

    const eventId = randomId('cfe_');
    this.db
      .prepare(
        `INSERT INTO classroom_focus_events
           (id, session_id, lesson_id, class_id, student_id, student_name, event_type, occurred_at, returned_at, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        eventId,
        session.id,
        lessonId,
        session.class_id,
        studentId,
        input.studentName ? String(input.studentName).slice(0, 64) : null,
        action,
        occurredAt,
        now,
      );

    return {
      accepted: true,
      sessionId: session.id,
      eventId,
      eventType: action,
      occurredAt,
      returnedAt: null,
      durationMs: null,
      studentAwayMs: this.sumStudentAwayMs(session.id, studentId),
    };
  }

  /**
   * 课节聚合快照：课后报告与教师端实时面板共用同一份口径
   * （实时面板每次收到推送就整体替换，因此推送再多也不会「刷屏」）。
   */
  getLessonSummary(lessonId: string, options: { sessionId?: string | null } = {}): FocusLessonSummary {
    const session = options.sessionId
      ? ((this.db
          .prepare('SELECT id, lesson_id, class_id, stage FROM classroom_sessions WHERE id = ? AND lesson_id = ?')
          .get(options.sessionId, lessonId) as FocusSessionRow | undefined) ?? null)
      : this.findLatestSession(lessonId);

    const base: FocusLessonSummary = {
      lessonId,
      sessionId: session?.id ?? null,
      classId: session?.class_id ?? null,
      stage: session?.stage ?? null,
      collectionEnabled: session?.stage === FOCUS_COLLECTION_STAGE,
      totals: {
        eventCount: 0,
        studentCount: 0,
        awayMs: 0,
        pendingReturnCount: 0,
        byType: { blur: 0, visibilitychange: 0, pagehide: 0 },
      },
      students: [],
      updatedAt: Date.now(),
    };
    if (!session) return base;

    const rows = this.db
      .prepare(
        `SELECT student_id, student_name, event_type, occurred_at, returned_at, duration_ms
           FROM classroom_focus_events
          WHERE session_id = ?
          ORDER BY occurred_at ASC`,
      )
      .all(session.id) as Array<
      Pick<FocusEventRow, 'student_id' | 'student_name' | 'event_type' | 'occurred_at' | 'returned_at' | 'duration_ms'>
    >;

    const byStudent = new Map<string, FocusStudentSummary>();
    const byType: Record<FocusEventType, number> = { blur: 0, visibilitychange: 0, pagehide: 0 };

    for (const row of rows) {
      if ((FOCUS_EVENT_TYPES as readonly string[]).includes(row.event_type)) {
        byType[row.event_type as FocusEventType] += 1;
      }
      const current = byStudent.get(row.student_id) ?? {
        studentId: row.student_id,
        studentName: row.student_name,
        eventCount: 0,
        awayMs: 0,
        longestAwayMs: 0,
        lastLeftAt: 0,
        lastReturnedAt: null,
        pendingReturn: false,
      };
      current.eventCount += 1;
      if (row.student_name) current.studentName = row.student_name;
      const duration = typeof row.duration_ms === 'number' ? row.duration_ms : 0;
      current.awayMs += duration;
      current.longestAwayMs = Math.max(current.longestAwayMs, duration);
      if (row.occurred_at >= current.lastLeftAt) {
        current.lastLeftAt = row.occurred_at;
        current.lastReturnedAt = row.returned_at;
        current.pendingReturn = row.returned_at == null;
      }
      byStudent.set(row.student_id, current);
    }

    const allStudents = Array.from(byStudent.values());
    base.students = allStudents
      .sort((a, b) => {
        if (a.pendingReturn !== b.pendingReturn) return a.pendingReturn ? -1 : 1;
        return b.lastLeftAt - a.lastLeftAt;
      })
      .slice(0, MAX_SUMMARY_STUDENTS);
    // 合计按全量学生算，不受列表截断影响（大班课堂列表截断不等于少算时长）。
    base.totals = {
      eventCount: rows.length,
      studentCount: allStudents.length,
      awayMs: allStudents.reduce((sum, item) => sum + item.awayMs, 0),
      pendingReturnCount: allStudents.filter((item) => item.pendingReturn).length,
      byType,
    };
    return base;
  }

  /**
   * 学期整体记录：按学生 / 班级 / 课节汇总。
   *
   * 只读，不写任何审计；`allowedClassIds` 由路由层按会话角色生成，
   * 教师拿到的永远是「自己名下班级」的集合。
   */
  getSemesterSummary(query: FocusSemesterQuery = {}): FocusSemesterSummary {
    const groupBy: FocusSemesterGroupBy =
      query.groupBy === 'class' || query.groupBy === 'lesson' ? query.groupBy : 'student';
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 500);

    const conditions: string[] = ['1 = 1'];
    const params: Array<string | number> = [];

    if (query.academicYear) {
      conditions.push('cs.academic_year = ?');
      params.push(query.academicYear);
    }
    if (query.classId) {
      conditions.push('f.class_id = ?');
      params.push(query.classId);
    }
    if (query.studentId) {
      conditions.push('f.student_id = ?');
      params.push(query.studentId);
    }
    if (query.lessonId) {
      conditions.push('f.lesson_id = ?');
      params.push(query.lessonId);
    }
    if (typeof query.from === 'number' && Number.isFinite(query.from)) {
      conditions.push('f.occurred_at >= ?');
      params.push(query.from);
    }
    if (typeof query.to === 'number' && Number.isFinite(query.to)) {
      conditions.push('f.occurred_at <= ?');
      params.push(query.to);
    }

    const allowed = query.allowedClassIds;
    if (Array.isArray(allowed)) {
      if (allowed.length === 0) {
        return {
          groupBy,
          filters: {
            academicYear: query.academicYear ?? null,
            classId: query.classId ?? null,
            studentId: query.studentId ?? null,
            lessonId: query.lessonId ?? null,
            from: query.from ?? null,
            to: query.to ?? null,
          },
          totals: { sessionCount: 0, eventCount: 0, studentCount: 0, awayMs: 0, pendingReturnCount: 0 },
          groups: [],
        };
      }
      conditions.push(`f.class_id IN (${allowed.map(() => '?').join(',')})`);
      params.push(...allowed);
    }

    const where = conditions.join(' AND ');
    const fromClause = `FROM classroom_focus_events f
        LEFT JOIN classroom_sessions cs ON cs.id = f.session_id
        LEFT JOIN lessons l ON l.id = f.lesson_id
        LEFT JOIN classes c ON c.id = f.class_id`;

    const totalsRow = this.db
      .prepare(
        `SELECT COUNT(*) AS event_count,
                COUNT(DISTINCT f.student_id) AS student_count,
                COUNT(DISTINCT f.session_id) AS session_count,
                COALESCE(SUM(f.duration_ms), 0) AS away_ms,
                COALESCE(SUM(CASE WHEN f.returned_at IS NULL THEN 1 ELSE 0 END), 0) AS pending_count
           ${fromClause}
          WHERE ${where}`,
      )
      .get(...params) as
      | {
          event_count: number;
          student_count: number;
          session_count: number;
          away_ms: number;
          pending_count: number;
        }
      | undefined;

    const groupSelect: Record<FocusSemesterGroupBy, { key: string; extra: string; group: string; order: string }> = {
      student: {
        key: 'f.student_id',
        extra: 'MAX(f.student_name) AS student_name',
        group: 'f.student_id',
        order: 'away_ms DESC',
      },
      class: {
        key: "COALESCE(f.class_id, '')",
        extra: 'MAX(c.name) AS class_name',
        group: 'f.class_id',
        order: 'away_ms DESC',
      },
      lesson: {
        key: 'f.lesson_id',
        extra: 'MAX(l.title) AS lesson_title, MAX(f.class_id) AS class_id, MAX(c.name) AS class_name',
        group: 'f.lesson_id',
        order: 'away_ms DESC',
      },
    };
    const spec = groupSelect[groupBy];

    const groups = this.db
      .prepare(
        `SELECT ${spec.key} AS group_key,
                ${spec.extra},
                COUNT(*) AS event_count,
                COUNT(DISTINCT f.student_id) AS student_count,
                COUNT(DISTINCT f.session_id) AS session_count,
                COALESCE(SUM(f.duration_ms), 0) AS away_ms,
                COALESCE(MAX(f.duration_ms), 0) AS longest_away_ms,
                COALESCE(SUM(CASE WHEN f.returned_at IS NULL THEN 1 ELSE 0 END), 0) AS pending_count,
                MAX(f.occurred_at) AS last_occurred_at
           ${fromClause}
          WHERE ${where}
          GROUP BY ${spec.group}
          ORDER BY ${spec.order}
          LIMIT ?`,
      )
      .all(...params, limit) as Array<{
      group_key: string;
      student_name?: string | null;
      class_name?: string | null;
      lesson_title?: string | null;
      class_id?: string | null;
      event_count: number;
      student_count: number;
      session_count: number;
      away_ms: number;
      longest_away_ms: number;
      pending_count: number;
      last_occurred_at: number | null;
    }>;

    return {
      groupBy,
      filters: {
        academicYear: query.academicYear ?? null,
        classId: query.classId ?? null,
        studentId: query.studentId ?? null,
        lessonId: query.lessonId ?? null,
        from: query.from ?? null,
        to: query.to ?? null,
      },
      totals: {
        sessionCount: totalsRow?.session_count ?? 0,
        eventCount: totalsRow?.event_count ?? 0,
        studentCount: totalsRow?.student_count ?? 0,
        awayMs: totalsRow?.away_ms ?? 0,
        pendingReturnCount: totalsRow?.pending_count ?? 0,
      },
      groups: groups.map((row) => ({
        key: String(row.group_key ?? ''),
        groupBy,
        studentId: groupBy === 'student' ? String(row.group_key ?? '') : null,
        studentName: row.student_name ?? null,
        classId:
          groupBy === 'lesson' ? (row.class_id ?? null) : groupBy === 'class' ? String(row.group_key ?? '') : null,
        className: row.class_name ?? null,
        lessonId: groupBy === 'lesson' ? String(row.group_key ?? '') : null,
        lessonTitle: row.lesson_title ?? null,
        sessionCount: row.session_count,
        eventCount: row.event_count,
        studentCount: row.student_count,
        awayMs: row.away_ms,
        longestAwayMs: row.longest_away_ms,
        pendingReturnCount: row.pending_count,
        lastOccurredAt: row.last_occurred_at ?? null,
      })),
    };
  }

  private findOpenEvent(sessionId: string, studentId: string): FocusEventRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM classroom_focus_events
          WHERE session_id = ? AND student_id = ? AND returned_at IS NULL
          ORDER BY occurred_at DESC
          LIMIT 1`,
      )
      .get(sessionId, studentId) as FocusEventRow | undefined;
    return row ?? null;
  }

  private sumStudentAwayMs(sessionId: string, studentId: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(duration_ms), 0) AS away_ms
           FROM classroom_focus_events
          WHERE session_id = ? AND student_id = ?`,
      )
      .get(sessionId, studentId) as { away_ms: number } | undefined;
    return row?.away_ms ?? 0;
  }
}
