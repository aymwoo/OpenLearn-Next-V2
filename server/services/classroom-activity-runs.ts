/**
 * 课堂活动运行层（Issue IL1C2T 阶段 1 · 学案 survey）。
 *
 * 职责边界：
 * - **运行实例**复用 `activity_runs`（见 `ActivityRunService.startForActivity`）；
 * - **作答**仍写各活动自己的业务表（survey → `activity_progress.submission_json`），
 *   本模块只做只读聚合，不建统一作答表；
 * - **聚合**按运行窗口（`started_at`）收窄，避免课前异步填答污染当堂统计；
 * - **脱敏**选择题只给选项分布，文本题只给作答份数，绝不回传个体答案。
 */
import type { Database as BetterSqliteDatabase } from 'better-sqlite3';

export interface ActivityRunRow {
  id: string;
  activity_id: string;
  provider_id: string;
  lesson_id: string | null;
  class_id: string | null;
  state: string;
  actor_id: string | null;
  started_at: number;
  ended_at: number | null;
  payload_json: string | null;
}

export type SurveyQuestionType = 'single' | 'multiple' | 'text';

export interface SurveyQuestionConfig {
  id: string;
  title: string;
  type: SurveyQuestionType;
  options: string[];
  required: boolean;
}

export interface SurveyQuestionAggregate {
  id: string;
  title: string;
  type: SurveyQuestionType;
  options: string[];
  /** 选择题：选项 → 选择人次（多选按人次累加）。 */
  distribution?: Record<string, number>;
  /** 文本题：已作答份数（不回传文本内容）。 */
  answered?: number;
}

export interface ActivityRunAggregate {
  runId: string;
  activityId: string;
  activityTitle: string;
  activityType: string;
  startedAt: number;
  endsAt: number | null;
  expired: boolean;
  /** 运行窗口内提交过的学生数。 */
  participants: number;
  /** 运行窗口内状态达到 submitted/graded 的学生数。 */
  completed: number;
  /** 班级名单人数；无班级时为 null。 */
  totalStudents: number | null;
  questions: SurveyQuestionAggregate[];
}

export interface ActivityRunView extends ActivityRunAggregate {
  /** 未结束（运行中且未超时）。 */
  active: boolean;
}

const ACTIVE_STATES = new Set(['running', 'paused']);

/** `ActivityRunService` 的内存记录 → `activity_runs` 行结构，供视图/聚合函数复用。 */
export function recordToRunRow(record: {
  runId: string;
  activityId: string;
  providerId: string;
  lessonId: string | null;
  classId: string | null;
  state: string;
  actorId: string | null;
  startedAt: number;
  endedAt: number | null;
  payload: Record<string, unknown> | null;
}): ActivityRunRow {
  return {
    id: record.runId,
    activity_id: record.activityId,
    provider_id: record.providerId,
    lesson_id: record.lessonId,
    class_id: record.classId,
    state: record.state,
    actor_id: record.actorId,
    started_at: record.startedAt,
    ended_at: record.endedAt,
    payload_json: record.payload ? JSON.stringify(record.payload) : null,
  };
}

/** 允许客户端传裸 id 或 `xuean:<id>`，统一归一为 `xuean:` 前缀。 */
export function normalizeXueanActivityId(raw: unknown): { activityId: string; localId: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const localId = trimmed.startsWith('xuean:') ? trimmed.slice('xuean:'.length) : trimmed;
  if (!localId || localId.includes(':')) return null;
  return { activityId: `xuean:${localId}`, localId };
}

export function parseSurveyConfig(configJson: string | null | undefined): SurveyQuestionConfig[] {
  if (!configJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(configJson);
  } catch {
    return [];
  }
  const config =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  const rawQuestions = Array.isArray(config.questions) ? config.questions : [];
  const questions: SurveyQuestionConfig[] = [];
  rawQuestions.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const record = item as Record<string, unknown>;
    const type: SurveyQuestionType = record.type === 'multiple' || record.type === 'text' ? record.type : 'single';
    questions.push({
      id: typeof record.id === 'string' && record.id ? record.id : `q${index + 1}`,
      title: typeof record.title === 'string' ? record.title : '',
      type,
      options: Array.isArray(record.options)
        ? record.options.filter((option): option is string => typeof option === 'string')
        : [],
      required: record.required !== false,
    });
  });
  return questions;
}

/** 兼容学生端提交格式 `{type,content}`，content 为 `{"answers":{...}}` 的 JSON 字符串。 */
export function readSubmittedAnswers(submissionJson: string | null | undefined): Record<string, unknown> | null {
  if (!submissionJson) return null;
  try {
    const parsed = JSON.parse(submissionJson) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const content = (parsed as Record<string, unknown>).content;
    if (typeof content !== 'string' || !content) return null;
    const inner = JSON.parse(content) as unknown;
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return null;
    const answers = (inner as Record<string, unknown>).answers;
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return null;
    return answers as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface ActivityRunWindow {
  durationSeconds: number | null;
  endsAt: number | null;
  expired: boolean;
}

export function readRunWindow(row: Pick<ActivityRunRow, 'started_at' | 'payload_json' | 'state'>): ActivityRunWindow {
  let durationSeconds: number | null = null;
  if (row.payload_json) {
    try {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      const raw = payload.durationSeconds;
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) durationSeconds = raw;
    } catch {
      durationSeconds = null;
    }
  }
  const endsAt = durationSeconds ? row.started_at + durationSeconds * 1000 : null;
  const ended = !ACTIVE_STATES.has(row.state);
  return { durationSeconds, endsAt, expired: ended || (endsAt !== null && Date.now() >= endsAt) };
}

/** 当前课节仍在运行的活动实例（DB 口径；服务重启后会变为 interrupted，不再返回）。 */
export function getActiveActivityRunRow(db: BetterSqliteDatabase, lessonId: string): ActivityRunRow | null {
  try {
    return (
      (db
        .prepare(
          `SELECT * FROM activity_runs
            WHERE lesson_id = ? AND state IN ('running', 'paused')
            ORDER BY started_at DESC
            LIMIT 1`,
        )
        .get(lessonId) as ActivityRunRow | undefined) ?? null
    );
  } catch {
    // 最小测试库可能没有 activity_runs 表：视为无运行实例，不阻断课堂。
    return null;
  }
}

function readActivityTitle(db: BetterSqliteDatabase, activityId: string): string {
  const localId = activityId.startsWith('xuean:') ? activityId.slice('xuean:'.length) : activityId;
  try {
    const row = db.prepare('SELECT title FROM lesson_activities WHERE id = ?').get(localId) as
      { title?: string } | undefined;
    return row?.title ?? '';
  } catch {
    return '';
  }
}

function readActivityType(db: BetterSqliteDatabase, activityId: string): string {
  const localId = activityId.startsWith('xuean:') ? activityId.slice('xuean:'.length) : activityId;
  try {
    const row = db.prepare('SELECT type FROM lesson_activities WHERE id = ?').get(localId) as
      { type?: string } | undefined;
    return row?.type ?? '';
  } catch {
    return '';
  }
}

interface ProgressSubmissionRow {
  student_id: string;
  status: string;
  verified: number;
  submission_json: string | null;
}

/**
 * 运行窗口内的学生提交。
 *
 * 窗口口径 = `last_activity_at >= run.started_at`（运行前完成的旧提交不计入，
 * 运行中重新编辑会刷新 `last_activity_at`，因此仍计入）。
 */
function readRunSubmissions(
  db: BetterSqliteDatabase,
  run: Pick<ActivityRunRow, 'activity_id' | 'class_id' | 'started_at'>,
): ProgressSubmissionRow[] {
  const localId = run.activity_id.startsWith('xuean:') ? run.activity_id.slice('xuean:'.length) : run.activity_id;
  try {
    if (run.class_id) {
      return db
        .prepare(
          `SELECT ap.student_id, ap.status, ap.verified, ap.submission_json
             FROM activity_progress ap
             JOIN class_students cs ON cs.class_id = ? AND cs.student_id = ap.student_id
            WHERE ap.activity_id = ?
              AND ap.last_activity_at IS NOT NULL
              AND ap.last_activity_at >= ?`,
        )
        .all(run.class_id, localId, run.started_at) as ProgressSubmissionRow[];
    }
    return db
      .prepare(
        `SELECT ap.student_id, ap.status, ap.verified, ap.submission_json
           FROM activity_progress ap
          WHERE ap.activity_id = ?
            AND ap.last_activity_at IS NOT NULL
            AND ap.last_activity_at >= ?`,
      )
      .all(localId, run.started_at) as ProgressSubmissionRow[];
  } catch {
    return [];
  }
}

function countClassStudents(db: BetterSqliteDatabase, classId: string | null): number | null {
  if (!classId) return null;
  try {
    const row = db.prepare('SELECT COUNT(*) AS n FROM class_students WHERE class_id = ?').get(classId) as
      { n?: number } | undefined;
    return Number(row?.n) || 0;
  } catch {
    return null;
  }
}

/**
 * 聚合一次运行窗口内的 survey 作答。
 *
 * 文本题只统计份数：把学生原文推上大屏需要「教师精选上屏」机制（阶段 2），
 * 阶段 1 不冒险把未审核内容投给全班。
 */
export function aggregateSurveyRun(db: BetterSqliteDatabase, run: ActivityRunRow): ActivityRunAggregate {
  const localId = run.activity_id.startsWith('xuean:') ? run.activity_id.slice('xuean:'.length) : run.activity_id;
  let questions: SurveyQuestionConfig[] = [];
  try {
    const activity = db.prepare('SELECT config_json FROM lesson_activities WHERE id = ?').get(localId) as
      { config_json?: string | null } | undefined;
    questions = parseSurveyConfig(activity?.config_json);
  } catch {
    // 活动行缺失/损坏时按空题目处理，大屏显示空态而非报错
  }

  const rows = readRunSubmissions(db, run);
  const answersByStudent = rows.map((row) => readSubmittedAnswers(row.submission_json));

  const aggregateQuestions: SurveyQuestionAggregate[] = questions.map((question) => {
    if (question.type === 'text') {
      const answered = answersByStudent.filter((answers) => {
        if (!answers) return false;
        const value = answers[question.id];
        return typeof value === 'string' && value.trim().length > 0;
      }).length;
      return { id: question.id, title: question.title, type: question.type, options: [], answered };
    }

    const distribution: Record<string, number> = {};
    for (const option of question.options) distribution[option] = 0;
    for (const answers of answersByStudent) {
      if (!answers) continue;
      const value = answers[question.id];
      const picked = Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string')
        : typeof value === 'string'
          ? [value]
          : [];
      for (const option of picked) {
        // 只统计问卷定义内的选项，防止历史脏值污染分布
        if (option in distribution) distribution[option] += 1;
      }
    }
    return {
      id: question.id,
      title: question.title,
      type: question.type,
      options: [...question.options],
      distribution,
    };
  });

  const completed = rows.filter(
    (row) => row.verified === 1 || row.status === 'submitted' || row.status === 'graded',
  ).length;
  const window = readRunWindow(run);

  return {
    runId: run.id,
    activityId: run.activity_id,
    activityTitle: readActivityTitle(db, run.activity_id),
    activityType: readActivityType(db, run.activity_id),
    startedAt: run.started_at,
    endsAt: window.endsAt,
    expired: window.expired,
    participants: rows.length,
    completed,
    totalStudents: countClassStudents(db, run.class_id),
    questions: aggregateQuestions,
  };
}

export interface BuildActivityRunViewOptions {
  /** 学生端不下发聚合明细（大屏走独立公开接口）。 */
  includeAggregate?: boolean;
}

/** 统一的大屏/教师端/学生端运行视图。 */
export function buildActivityRunView(
  db: BetterSqliteDatabase,
  run: ActivityRunRow,
  options: BuildActivityRunViewOptions = {},
): ActivityRunView {
  const window = readRunWindow(run);
  const aggregate = options.includeAggregate
    ? aggregateSurveyRun(db, run)
    : {
        runId: run.id,
        activityId: run.activity_id,
        activityTitle: readActivityTitle(db, run.activity_id),
        activityType: readActivityType(db, run.activity_id),
        startedAt: run.started_at,
        endsAt: window.endsAt,
        expired: window.expired,
        participants: 0,
        completed: 0,
        totalStudents: countClassStudents(db, run.class_id),
        questions: [] as SurveyQuestionAggregate[],
      };
  return { ...aggregate, active: ACTIVE_STATES.has(run.state) && !window.expired };
}

export type RunSubmissionValidation =
  { ok: true; run: ActivityRunRow } | { ok: false; status: 400 | 403 | 404 | 409; error: string };

/**
 * 校验「带 runId 的活动提交」是否落在一个有效的运行窗口内。
 *
 * 只对显式带 `runId` 的提交生效：不带 runId 的走原有异步学案路径，
 * 不受课堂运行影响（阶段 1 不改变既有行为）。
 */
export function validateRunSubmission(
  db: BetterSqliteDatabase,
  input: { runId: string; activityId: string; studentId: string; enforceMembership: boolean },
): RunSubmissionValidation {
  let run: ActivityRunRow | undefined;
  try {
    run = db.prepare('SELECT * FROM activity_runs WHERE id = ?').get(input.runId) as ActivityRunRow | undefined;
  } catch {
    run = undefined;
  }
  if (!run) return { ok: false, status: 404, error: 'Activity run not found' };
  if (run.activity_id !== `xuean:${input.activityId}`) {
    return { ok: false, status: 400, error: 'Activity run does not belong to this activity' };
  }
  if (!ACTIVE_STATES.has(run.state)) {
    return { ok: false, status: 409, error: 'Activity run is not active' };
  }
  if (readRunWindow(run).expired) {
    return { ok: false, status: 409, error: 'Activity run has ended' };
  }
  if (input.enforceMembership && run.class_id) {
    try {
      const member = db
        .prepare('SELECT 1 AS ok FROM class_students WHERE class_id = ? AND student_id = ?')
        .get(run.class_id, input.studentId) as { ok?: number } | undefined;
      if (!member) return { ok: false, status: 403, error: 'Not a class member' };
    } catch {
      // 名单表缺失时退化为不阻断，避免课堂提交因环境问题失败
    }
  }
  return { ok: true, run };
}
