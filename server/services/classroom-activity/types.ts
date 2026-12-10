/**
 * 课堂互动运行层 · 统一协议（Issue IL1C2T 阶段 2/3）。
 *
 * 设计口径（与 issue 的「已对齐的决策」一致）：
 * - **不新建统一作答表**：每个活动仍写自己的业务表（`activity_progress` /
 *   `lesson_discussions` / `assessment_answers` / `lesson_quiz_submissions` /
 *   `classroom_poll_votes`），本层只做只读聚合；
 * - **统一到渲染描述**：服务端不返回个体作答，只返回 `blocks`（分布 / 计数 /
 *   词云 / 精选 / 分数段 / 正确率），由大屏与教师端按块渲染 —— 新活动只要产出
 *   同样的块，就能复用同一张大屏卡片；
 * - **运行实例复用 `activity_runs`**：`payload_json` 只放运行配置与聚合游标
 *   （时长、匿名、精选条目），不存逐人答案。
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

/** 大屏/教师端可见的渲染块：只有聚合值，没有个体原文（精选除外，需教师操作）。 */
export type ActivityBlock =
  | {
      kind: 'distribution';
      id: string;
      title: string;
      /** 多选时按人次累加，占比分母是参与人数而非总票数。 */
      multiple?: boolean;
      options: { label: string; count: number; share: number }[];
    }
  | {
      kind: 'count';
      id: string;
      title: string;
      count: number;
      unit?: 'answers' | 'posts' | 'replies' | 'participants';
    }
  | {
      kind: 'words';
      id: string;
      title: string;
      /** 参与词频统计的作答份数。 */
      sourceCount: number;
      items: { text: string; count: number }[];
    }
  | {
      kind: 'curated';
      id: string;
      title: string;
      /** 教师「精选上屏」去标识后的文本；作者信息不上屏。 */
      items: { id: string; text: string; pickedAt: number }[];
    }
  | {
      kind: 'score';
      id: string;
      title: string;
      average: number | null;
      max: number | null;
      buckets: { label: string; count: number }[];
    }
  | {
      kind: 'accuracy';
      id: string;
      title: string;
      correct: number;
      answered: number;
      rate: number | null;
    }
  | {
      kind: 'hint';
      id: string;
      text: string;
    };

export interface ActivityAggregate {
  runId: string;
  /** 统一活动 id（`xuean:<id>` / `assessment:<id>` / `lesson-quiz:<elementId>`）。 */
  activityId: string;
  /** 活动类型（survey / discussion / form / assessment / lesson-quiz / 插件类型）。 */
  activityType: string;
  activityTitle: string;
  /** 运行窗口内提交过的学生数。 */
  participants: number;
  /** 运行窗口内状态达到 submitted/graded 的完成人数。 */
  completed: number;
  /** 班级名单人数；无班级时为 null。 */
  totalStudents: number | null;
  startedAt: number;
  endsAt: number | null;
  expired: boolean;
  /** 活动引导语（讨论话题 / 问卷说明），可空。 */
  prompt: string;
  blocks: ActivityBlock[];
  /** 阶段 1 兼容字段：survey 的逐题分布，新前端读 `blocks`。 */
  questions: SurveyQuestionAggregate[];
}

export interface ActivityRunView extends ActivityAggregate {
  active: boolean;
  /** 聚合版本号：每次聚合结果变化时递增，前端据此跳过无意义重渲染。 */
  revision: number;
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
  distribution?: Record<string, number>;
  answered?: number;
}

/** Cockpit 活动清单条目。 */
export interface ClassroomActivityOption {
  /** 统一活动 id（`xuean:<id>` / `assessment:<id>`）。 */
  activityId: string;
  activityType: string;
  title: string;
  /** 活动来源，用于前端分组：学案 / 测评。 */
  source: 'xuean' | 'assessment';
  /** 需教师补充的运行参数（如测评的 assignmentId）。 */
  meta?: Record<string, unknown>;
}

export interface HandlerListContext {
  lessonId: string;
  classId: string | null;
}

export interface HandlerStartContext {
  lessonId: string;
  classId: string | null;
  localId: string;
  /** 请求体透传，供评估类活动读取 assignmentId 等参数。 */
  body: Record<string, unknown>;
}

export interface ClassroomActivityHandler {
  /** 活动类型：xuean 的 `survey`/`discussion`/`form`，以及 `assessment`、`lesson-quiz`、`xuean:generic`。 */
  type: string;
  label: { zh: string; en: string };
  /** 是否支持从课堂发起运行实例。 */
  runnable: boolean;
  /** 本课可选活动清单（只有「来源型」活动需要实现）。 */
  listAvailable?: (db: BetterSqliteDatabase, ctx: HandlerListContext) => ClassroomActivityOption[];
  /** 发起前的业务校验（归属/发布状态/参数完整性）。 */
  validateStart?: (
    db: BetterSqliteDatabase,
    ctx: HandlerStartContext,
  ) => { ok: true } | { ok: false; status: number; error: string };
  /** 运行窗口内的只读聚合。 */
  aggregate: (db: BetterSqliteDatabase, run: ActivityRunRow) => ActivityAggregate;
  /** 讨论类活动的「精选上屏」，返回去标识条目。 */
  curate?: (
    db: BetterSqliteDatabase,
    run: ActivityRunRow,
    input: { postId: string },
  ) =>
    { ok: true; item: { id: string; text: string; pickedAt: number } } | { ok: false; status: number; error: string };
}

const handlers = new Map<string, ClassroomActivityHandler>();

export function registerClassroomActivityHandler(handler: ClassroomActivityHandler): void {
  handlers.set(handler.type, handler);
}

export function listClassroomActivityHandlers(): ClassroomActivityHandler[] {
  return [...handlers.values()];
}

export function getClassroomActivityHandler(type: string): ClassroomActivityHandler | null {
  return handlers.get(type) ?? null;
}

/** 未单独实现的活动走通用兜底：仍能统计参与/完成，不编造分布。 */
export function resolveClassroomActivityHandler(
  activityId: string,
  activityType: string,
): ClassroomActivityHandler | null {
  const exact = handlers.get(activityType);
  if (exact) return exact;
  if (activityId.startsWith('xuean:')) return handlers.get('xuean:generic') ?? null;
  return null;
}
