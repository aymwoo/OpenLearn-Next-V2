/**
 * 课堂活动运行层（Issue IL1C2T）。
 *
 * 本文件是运行层的公共门面：
 * - 运行实例复用 `activity_runs`（`ActivityRunService.startForActivity`）；
 * - 作答仍写各活动自己的业务表，这里只做只读聚合；
 * - 具体活动类型的分发与聚合实现见 `services/classroom-activity/handlers.ts`；
 * - 输出统一的 `blocks`，大屏与教师端按块渲染，不认活动类型。
 */
import type { Database as BetterSqliteDatabase } from 'better-sqlite3';
import type {
  ActivityAggregate,
  ActivityRunRow,
  ActivityRunView,
  ClassroomActivityOption,
} from './classroom-activity/types.js';
import {
  listClassroomActivityHandlers,
  registerClassroomActivityHandler,
  resolveClassroomActivityHandler,
} from './classroom-activity/types.js';
import {
  buildLessonQuizLiveView,
  parseFormConfig,
  parseSurveyConfig,
  readRunPayload,
  readRunWindow,
  readSubmittedAnswers,
} from './classroom-activity/handlers.js';

export type { ActivityBlock, ActivityAggregate, ActivityRunRow, ActivityRunView } from './classroom-activity/types.js';
export type { LessonQuizLiveView } from './classroom-activity/handlers.js';
export {
  buildLessonQuizLiveView,
  parseFormConfig,
  parseSurveyConfig,
  readSubmittedAnswers,
  readRunPayload,
  readRunWindow,
};
export { listClassroomActivityHandlers, registerClassroomActivityHandler, resolveClassroomActivityHandler };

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

export type ActivityIdPrefix = 'xuean' | 'assessment';

/**
 * 归一化客户端传来的活动 id。
 *
 * - 允许裸 id（默认按学案处理，兼容阶段 1 的调用方）；
 * - 也允许显式 `xuean:<id>` / `assessment:<id>`。
 */
export function normalizeActivityId(
  raw: unknown,
  defaultPrefix: ActivityIdPrefix = 'xuean',
): { activityId: string; localId: string; prefix: ActivityIdPrefix } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const matched = /^(xuean|assessment):(.+)$/.exec(trimmed);
  const prefix = (matched?.[1] as ActivityIdPrefix | undefined) ?? defaultPrefix;
  const localId = matched ? matched[2] : trimmed;
  if (!localId || localId.includes(':')) return null;
  return { activityId: `${prefix}:${localId}`, localId, prefix };
}

/** 兼容阶段 1 的调用点：只接受学案活动 id。 */
export function normalizeXueanActivityId(raw: unknown): { activityId: string; localId: string } | null {
  const normalized = normalizeActivityId(raw, 'xuean');
  if (!normalized || normalized.prefix !== 'xuean') return null;
  return { activityId: normalized.activityId, localId: normalized.localId };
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

/** 聚合一次运行；未知活动类型退化为「参与/完成计数」，不编造分布。 */
export function aggregateActivityRun(db: BetterSqliteDatabase, run: ActivityRunRow): ActivityAggregate {
  const payload = readRunPayload(run);
  const activityType = typeof payload.activityType === 'string' && payload.activityType ? payload.activityType : '';
  const handler = resolveClassroomActivityHandler(run.activity_id, activityType);
  if (!handler) {
    return {
      runId: run.id,
      activityId: run.activity_id,
      activityType: activityType || 'unknown',
      activityTitle: typeof payload.activityTitle === 'string' ? payload.activityTitle : '',
      participants: 0,
      completed: 0,
      totalStudents: null,
      startedAt: run.started_at,
      endsAt: null,
      expired: true,
      prompt: '',
      blocks: [{ kind: 'hint', id: 'unsupported', text: '该活动类型暂不支持课堂聚合。' }],
      questions: [],
    };
  }
  return handler.aggregate(db, run);
}

/** 阶段 1 兼容别名（学案问卷聚合）。 */
export function aggregateSurveyRun(db: BetterSqliteDatabase, run: ActivityRunRow): ActivityAggregate {
  return aggregateActivityRun(db, run);
}

/** 内容指纹：聚合结果变化时改变，供前端跳过无意义重渲染。 */
function revisionOf(payload: unknown): number {
  const text = JSON.stringify(payload);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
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
  const payload = readRunPayload(run);
  const window = readRunWindow(run);
  const activityType = typeof payload.activityType === 'string' ? payload.activityType : '';
  if (!options.includeAggregate) {
    // 学生端只拿定位信息：标题、时限、人数上限，不含任何作答分布。
    return {
      runId: run.id,
      activityId: run.activity_id,
      activityType,
      activityTitle: typeof payload.activityTitle === 'string' ? payload.activityTitle : '',
      participants: 0,
      completed: 0,
      totalStudents: null,
      startedAt: run.started_at,
      endsAt: window.endsAt,
      expired: window.expired,
      prompt: '',
      blocks: [],
      questions: [],
      active: ACTIVE_STATES.has(run.state) && !window.expired,
      revision: 0,
    };
  }

  const aggregate = aggregateActivityRun(db, run);
  return {
    ...aggregate,
    active: ACTIVE_STATES.has(run.state) && !window.expired,
    revision: revisionOf(aggregate),
  };
}

export type RunSubmissionValidation =
  { ok: true; run: ActivityRunRow } | { ok: false; status: 400 | 403 | 404 | 409; error: string };

/**
 * 校验「带 runId 的学案提交」是否落在一个有效的运行窗口内。
 *
 * 只对显式带 `runId` 的提交生效：不带 runId 的走原有异步学案路径，
 * 不受课堂运行影响。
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

/**
 * Cockpit 活动清单：把各处理器登记的「本课可选活动」合并去重。
 *
 * 阶段 2/3 只有学案（survey/discussion/form）与测评两类「来源型」活动；
 * 白板随堂测与快捷互动走各自既有入口，由前端清单直接调用。
 */
export function listClassroomActivities(
  db: BetterSqliteDatabase,
  ctx: { lessonId: string; classId: string | null },
): ClassroomActivityOption[] {
  const seen = new Set<string>();
  const items: ClassroomActivityOption[] = [];
  for (const handler of listClassroomActivityHandlers()) {
    if (!handler.runnable || !handler.listAvailable) continue;
    let options: ClassroomActivityOption[];
    try {
      options = handler.listAvailable(db, ctx);
    } catch {
      options = [];
    }
    for (const option of options) {
      if (seen.has(option.activityId)) continue;
      seen.add(option.activityId);
      items.push(option);
    }
  }
  return items;
}
