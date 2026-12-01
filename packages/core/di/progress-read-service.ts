/**
 * 进度只读服务（P2）。
 *
 * 契约见 `docs/architecture/progress-plugin-extension-contract.md` §5。
 * 第三方插件需要进度数据时不应直查 `student_lesson_progress` / `activity_progress`
 * （都在 sql-guard 禁读表里，且逐生明细属于学生隐私），统一走这里。
 *
 * 访问口径：
 * - `list*`：仅教师/管理员，且课节须过 `canSeeLesson`；传 `classId` 时还要校验班级归属，
 *   否则可借「同课节的别班」越权读到别的班的逐生进度。
 * - `getMyProgress`：任意登录角色。学生读本人；教师/管理员没有「本人进度」语义，
 *   返回零值骨架（不 403，避免插件在教师页面上因角色不同而崩）。
 *
 * 可见性：只统计 `visible = 1` 且已到 `release_at` 的活动，与学案学生端同一口径。
 */
import type { Database } from 'better-sqlite3';
import type { ActivityProgressView, IProgressReadService, LessonProgressView, MyProgressView } from './interfaces.js';
import { canSeeLesson } from './lesson-visibility.js';
import { currentLessonViewer, normalizeViewerRole, studentIdFromViewer, type LessonViewer } from './lesson-viewer.js';

export class ProgressReadAccessError extends Error {
  readonly status = 403;
  readonly code = 'PROGRESS_READ_FORBIDDEN';

  constructor(readonly reason: 'no_viewer' | 'not_staff' | 'forbidden') {
    super(
      reason === 'no_viewer'
        ? 'Progress read requires the signed-in user who invoked this plugin'
        : reason === 'not_staff'
          ? 'Only a teacher or administrator can read class progress'
          : 'Progress is not visible to the current user',
    );
    this.name = 'ProgressReadAccessError';
  }
}

/** `activity_progress` 与学案活动视图共用的可见条件（与学案学生端一致）。 */
const ACTIVITY_VISIBLE_CLAUSE = `la.visible = 1 AND (la.release_at IS NULL OR la.release_at <= ?)`;

interface LessonProgressRow {
  student_id: string;
  lesson_id: string;
  progress_percent: number | null;
  completed: number | null;
  verified: number | null;
  verified_progress_percent: number | null;
  revision: number | null;
  last_activity_at: number | null;
}

interface ActivityProgressRow {
  activity_id: string;
  lesson_id: string;
  student_id: string;
  status: string | null;
  progress_percent: number | null;
  verified: number | null;
  score: number | null;
  graded_at: number | null;
  last_activity_at: number | null;
  revision: number | null;
}

interface MyActivityRow {
  activity_id: string;
  status: string | null;
  progress_percent: number | null;
  verified: number | null;
  score: number | null;
}

export class ProgressReadService implements IProgressReadService {
  constructor(private readonly db: Database) {}

  async listLessonProgress(input: {
    lessonId: string;
    classId?: string | null;
    sinceRevision?: number;
  }): Promise<LessonProgressView[]> {
    const viewer = this.requireStaff();
    const lessonId = trimId(input?.lessonId);
    if (!lessonId) return [];
    const classId = trimId(input?.classId);

    // 班级归属先于数据查询：同课节可能被多个班共用，只按 classId 过滤
    // 会让教师读到别人的班的逐生进度。
    if (classId) this.assertClassOwned(viewer, classId);
    this.assertLessonVisible(viewer, lessonId);

    const since = normalizeRevision(input?.sinceRevision);
    const params: unknown[] = [Date.now(), lessonId, since];
    let classFilter = '';
    if (classId) {
      classFilter = 'AND p.student_id IN (SELECT cs.student_id FROM class_students cs WHERE cs.class_id = ?)';
      params.push(classId);
    }

    const rows = this.db
      .prepare(
        `SELECT p.student_id,
                p.lesson_id,
                p.progress_percent,
                p.completed,
                p.verified,
                p.verified_progress_percent,
                p.revision,
                (SELECT MAX(ap.last_activity_at)
                   FROM activity_progress ap
                   JOIN lesson_activities la ON la.id = ap.activity_id
                  WHERE la.lesson_id = p.lesson_id
                    AND ap.student_id = p.student_id
                    AND ${ACTIVITY_VISIBLE_CLAUSE}) AS last_activity_at
           FROM student_lesson_progress p
          WHERE p.lesson_id = ?
            AND p.revision > ?
            ${classFilter}
          ORDER BY p.student_id ASC`,
      )
      .all(...params) as LessonProgressRow[];

    return rows.map(toLessonProgressView);
  }

  async listActivityProgress(input: {
    lessonId: string;
    activityId: string;
    classId?: string | null;
    sinceRevision?: number;
  }): Promise<ActivityProgressView[]> {
    const viewer = this.requireStaff();
    const lessonId = trimId(input?.lessonId);
    const activityId = stripNamespace(trimId(input?.activityId));
    if (!lessonId || !activityId) return [];
    const classId = trimId(input?.classId);

    if (classId) this.assertClassOwned(viewer, classId);
    this.assertLessonVisible(viewer, lessonId);

    const since = normalizeRevision(input?.sinceRevision);
    // 占位符顺序：lesson_id → activity_id → release_at（可见条件）→ revision → classId
    const params: unknown[] = [lessonId, activityId, Date.now(), since];
    let classFilter = '';
    if (classId) {
      classFilter = 'AND ap.student_id IN (SELECT cs.student_id FROM class_students cs WHERE cs.class_id = ?)';
      params.push(classId);
    }

    const rows = this.db
      .prepare(
        `SELECT ap.activity_id,
                la.lesson_id,
                ap.student_id,
                ap.status,
                ap.progress_percent,
                ap.verified,
                ap.score,
                ap.graded_at,
                ap.last_activity_at,
                ap.revision
           FROM activity_progress ap
           JOIN lesson_activities la ON la.id = ap.activity_id
          WHERE la.lesson_id = ?
            AND ap.activity_id = ?
            AND ${ACTIVITY_VISIBLE_CLAUSE}
            AND ap.revision > ?
            ${classFilter}
          ORDER BY ap.student_id ASC`,
      )
      .all(...params) as ActivityProgressRow[];

    return rows.map(toActivityProgressView);
  }

  async getMyProgress(input: { lessonId: string }): Promise<MyProgressView> {
    const viewer = this.requireViewer();
    const lessonId = trimId(input?.lessonId);
    if (!lessonId) return { lessonId: '', progressPercent: 0, completed: false, activities: [] };

    this.assertLessonVisible(viewer, lessonId);

    const studentId = studentIdFromViewer(viewer);
    // 教师/管理员没有「本人进度」语义：给零值骨架而不是 403，
    // 免得插件在教师页面上因角色不同直接崩掉。
    if (!studentId) return { lessonId, progressPercent: 0, completed: false, activities: [] };

    const lessonRow = this.db
      .prepare('SELECT progress_percent, completed FROM student_lesson_progress WHERE lesson_id = ? AND student_id = ?')
      .get(lessonId, studentId) as { progress_percent: number | null; completed: number | null } | undefined;

    const activityRows = this.db
      .prepare(
        `SELECT la.id AS activity_id,
                ap.status,
                ap.progress_percent,
                ap.verified,
                ap.score
           FROM lesson_activities la
           LEFT JOIN activity_progress ap
             ON ap.activity_id = la.id AND ap.student_id = ?
          WHERE la.lesson_id = ?
            AND ${ACTIVITY_VISIBLE_CLAUSE}
          ORDER BY la.order_index ASC, la.id ASC`,
      )
      .all(studentId, lessonId, Date.now()) as MyActivityRow[];

    return {
      lessonId,
      progressPercent: Number(lessonRow?.progress_percent) || 0,
      completed: Boolean(lessonRow?.completed),
      activities: activityRows.map((row) => ({
        activityId: `xuean:${row.activity_id}`,
        status: row.status ?? 'not_started',
        progressPercent: Number(row.progress_percent) || 0,
        verified: Boolean(row.verified),
        score: row.score === null || row.score === undefined ? null : Number(row.score),
      })),
    };
  }

  private requireViewer(): LessonViewer {
    const viewer = currentLessonViewer();
    if (!viewer) throw new ProgressReadAccessError('no_viewer');
    return viewer;
  }

  private requireStaff(): LessonViewer {
    const viewer = this.requireViewer();
    const role = normalizeViewerRole(viewer);
    if (role !== 'teacher' && role !== 'administrator') throw new ProgressReadAccessError('not_staff');
    return viewer;
  }

  private assertLessonVisible(viewer: LessonViewer, lessonId: string): void {
    if (!canSeeLesson(this.db, viewer, lessonId)) {
      throw new ProgressReadAccessError('forbidden');
    }
  }

  /** 管理员不限；教师只可传自己名下的班级（与 `assignment-submission-service` 同口径）。 */
  private assertClassOwned(viewer: LessonViewer, classId: string): void {
    if (normalizeViewerRole(viewer) === 'administrator') return;
    const userId = viewer.userId || '';
    const username = viewer.username || '';
    if (!userId && !username) throw new ProgressReadAccessError('forbidden');
    const row = this.db
      .prepare('SELECT 1 AS ok FROM classes WHERE id = ? AND (owner_user_id = ? OR owner_user_id = ?) LIMIT 1')
      .get(classId, userId, username) as { ok: number } | undefined;
    if (!row) throw new ProgressReadAccessError('forbidden');
  }
}

function toLessonProgressView(row: LessonProgressRow): LessonProgressView {
  return {
    studentId: row.student_id,
    lessonId: row.lesson_id,
    progressPercent: Number(row.progress_percent) || 0,
    completed: Boolean(row.completed),
    verified: Boolean(row.verified),
    verifiedProgressPercent:
      row.verified_progress_percent === null || row.verified_progress_percent === undefined
        ? null
        : Number(row.verified_progress_percent),
    lastActivityAt:
      row.last_activity_at === null || row.last_activity_at === undefined ? null : Number(row.last_activity_at),
    revision: Number(row.revision) || 0,
  };
}

function toActivityProgressView(row: ActivityProgressRow): ActivityProgressView {
  return {
    activityId: `xuean:${row.activity_id}`,
    lessonId: row.lesson_id,
    studentId: row.student_id,
    status: row.status ?? 'not_started',
    progressPercent: Number(row.progress_percent) || 0,
    verified: Boolean(row.verified),
    score: row.score === null || row.score === undefined ? null : Number(row.score),
    gradedAt: row.graded_at === null || row.graded_at === undefined ? null : Number(row.graded_at),
    lastActivityAt:
      row.last_activity_at === null || row.last_activity_at === undefined ? null : Number(row.last_activity_at),
    revision: Number(row.revision) || 0,
  };
}

function trimId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 入参允许带 `xuean:` 前缀（与视图输出同一命名空间），查库前统一剥掉。 */
function stripNamespace(activityId: string): string {
  return activityId.startsWith('xuean:') ? activityId.slice('xuean:'.length) : activityId;
}

/** 非法/缺省的 `sinceRevision` 一律按 0 处理（= 全量），避免负数把过滤条件搞反。 */
function normalizeRevision(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}
