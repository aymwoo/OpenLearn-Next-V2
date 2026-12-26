/**
 * OpenLearn Answer Contract — 统一答题通道（Answer Channel）的共享类型与纯函数。
 *
 * 该包只允许包含类型与纯函数，禁止 import `server/` 或其它 `packages/core/*` 运行时模块，
 * 以免在 kernel / plugin-host / 领域服务之间形成环（与 `activity-contract` 同约定）。
 *
 * 阶段 1 只固化契约：DTO、状态机、错误码、ID 规则、提交策略判定。
 * 表结构见 `migrations/101_answer_channel.sql`，读写编排见 `server/services/answer/*`。
 *
 * @module
 */

// ── 来源与适配器 ────────────────────────────────────────────────────

/** 一次可作答对象的来源通道。与 `answer_activities.source_type` 一一对应。 */
export const ANSWER_SOURCE_TYPES = [
  'poll',
  'buzzer',
  'exit_ticket',
  'whiteboard_quiz',
  'assessment',
  'xuean_activity',
  'courseware',
  'surface_assignment',
  'plugin',
] as const;

export type AnswerSourceType = (typeof ANSWER_SOURCE_TYPES)[number];

/** 适配器 id。与 `answer_activities.adapter` 一一对应，数量少于来源（课件/作业共用 surface 语义）。 */
export const ANSWER_ADAPTERS = [
  'poll',
  'buzzer',
  'exit_ticket',
  'quiz',
  'assessment',
  'xuean',
  'courseware',
  'surface',
  'plugin',
] as const;

export type AnswerAdapterId = (typeof ANSWER_ADAPTERS)[number];

/** 来源 → 适配器的固定映射（优化计划 §9.1）。 */
export const ANSWER_SOURCE_ADAPTER: Readonly<Record<AnswerSourceType, AnswerAdapterId>> = {
  poll: 'poll',
  buzzer: 'buzzer',
  exit_ticket: 'exit_ticket',
  whiteboard_quiz: 'quiz',
  assessment: 'assessment',
  xuean_activity: 'xuean',
  courseware: 'courseware',
  surface_assignment: 'surface',
  plugin: 'plugin',
};

// ── 枚举 ────────────────────────────────────────────────────────────

/**
 * 事实源模式：
 * - `authoritative`：`answer_sessions/responses` 是写入事实源；
 * - `projection`：只登记 activity 绑定，作答数据实时读旧表并翻译成统一 DTO。
 */
export type AnswerMode = 'authoritative' | 'projection';

export const ANSWER_ACTIVITY_STATUSES = ['draft', 'open', 'closed', 'archived'] as const;
export type AnswerActivityStatus = (typeof ANSWER_ACTIVITY_STATUSES)[number];

export type AnswerIdentityMode = 'named' | 'anonymous';

export type AnswerGradingPolicy = 'none' | 'auto' | 'manual';

/** 提交策略：覆盖 / 首交为准 / 全场唯一赢家（抢答）。 */
export type AnswerSubmitPolicy = 'replace' | 'first_wins' | 'single_winner';

export const ANSWER_SESSION_STATUSES = ['in_progress', 'submitted', 'graded', 'released'] as const;
export type AnswerSessionStatus = (typeof ANSWER_SESSION_STATUSES)[number];

/** 题型：内置三类 + 插件注册的 `plugin:<pluginId>:<type>`。 */
export type AnswerItemType = 'choice' | 'text' | 'scale' | `plugin:${string}`;

/** 事件写入方类型。与 `answer_events.actor_kind` 的 CHECK 约束一致（计划 §4.2）。 */
export type AnswerActorKind = 'user' | 'teacher' | 'plugin' | 'system';

/** 提交后可见性：不可见 / 只看分数 / 连正确答案一起放（白板随堂测现状）。 */
export type AnswerRevealAfterSubmit = 'none' | 'score' | 'answer_index';

export interface AnswerRevealPolicy {
  readonly afterSubmit: AnswerRevealAfterSubmit;
  /** 是否展示逐题解析（不影响分数是否可见）。 */
  readonly analysis: boolean;
}

export const DEFAULT_ANSWER_REVEAL_POLICY: AnswerRevealPolicy = { afterSubmit: 'none', analysis: false };

// ── DTO ────────────────────────────────────────────────────────────

/**
 * 活动 DTO。**注意**：这里刻意不包含任何答案字段 ——
 * 正确答案只存在于 `answer_items.answer_key_json`，且没有对应的 DTO 字段，
 * 因此「学生版活动描述」天然不可能泄露答案键。
 */
export interface AnswerActivityDto {
  readonly id: string;
  readonly sourceType: AnswerSourceType;
  readonly sourceId: string;
  readonly adapter: AnswerAdapterId;
  readonly mode: AnswerMode;
  readonly lessonId: string | null;
  readonly classId: string | null;
  readonly classroomSessionId: string | null;
  readonly runId: string | null;
  readonly title: string;
  readonly status: AnswerActivityStatus;
  readonly identityMode: AnswerIdentityMode;
  readonly gradingPolicy: AnswerGradingPolicy;
  readonly submitPolicy: AnswerSubmitPolicy;
  readonly reveal: AnswerRevealPolicy;
  /** 插件/自定义活动配置（教师端渲染用），不含答案。 */
  readonly config: Readonly<Record<string, unknown>>;
  readonly pluginId: string | null;
  readonly createdBy: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** 题目 DTO（学生可见部分）。`answerKey` 不在 DTO 中，只留在服务端。 */
export interface AnswerItemDto {
  readonly id: string;
  readonly activityId: string;
  readonly itemKey: string;
  readonly ordinal: number;
  readonly type: AnswerItemType;
  readonly payload: unknown;
  readonly maxScore: number;
}

export interface AnswerSessionDto {
  readonly id: string;
  readonly activityId: string;
  /** 匿名活动 / 匿名会话在投影层置 null；`anon_key` 永不出现在 DTO。 */
  readonly studentId: string | null;
  readonly attemptNo: number;
  readonly status: AnswerSessionStatus;
  readonly startedAt: number;
  readonly deadlineAt: number | null;
  readonly submittedAt: number | null;
  readonly score: number | null;
  readonly maxScore: number | null;
  readonly needsManualReview: boolean;
  readonly revision: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AnswerResponseDto {
  readonly sessionId: string;
  readonly itemKey: string;
  readonly response: unknown;
  readonly score: number | null;
  readonly isCorrect: boolean | null;
  readonly feedback: string | null;
  readonly revision: number;
  readonly updatedAt: number;
}

export interface AnswerEventDto {
  readonly id: string;
  readonly activityId: string;
  readonly sessionId: string | null;
  readonly seq: number;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly actorId: string | null;
  readonly actorKind: AnswerActorKind;
  readonly createdAt: number;
}

// ── 错误码（稳定，供前端分支） ──────────────────────────────────────

export const ANSWER_ERROR_CODES = {
  INVALID_RESPONSE: 'ANSWER_INVALID_RESPONSE',
  FORBIDDEN: 'ANSWER_FORBIDDEN',
  NOT_FOUND: 'ANSWER_NOT_FOUND',
  SESSION_CLOSED: 'ANSWER_SESSION_CLOSED',
  IDEMPOTENCY_CONFLICT: 'ANSWER_IDEMPOTENCY_CONFLICT',
  SOURCE_RETIRED: 'ANSWER_SOURCE_RETIRED',
} as const;

export type AnswerErrorCode = (typeof ANSWER_ERROR_CODES)[keyof typeof ANSWER_ERROR_CODES];

/** 错误码 → HTTP 状态码（优化计划 §5.3）。 */
export const ANSWER_ERROR_STATUS: Readonly<Record<AnswerErrorCode, number>> = {
  ANSWER_INVALID_RESPONSE: 400,
  ANSWER_FORBIDDEN: 403,
  ANSWER_NOT_FOUND: 404,
  ANSWER_SESSION_CLOSED: 409,
  ANSWER_IDEMPOTENCY_CONFLICT: 409,
  ANSWER_SOURCE_RETIRED: 410,
};

// ── 状态机 ──────────────────────────────────────────────────────────

/**
 * 会话状态机（优化计划 §4.5）：
 *
 * ```
 * in_progress ──submit──▶ submitted ──grade──▶ graded ──release──▶ released
 *                              ▲                  │
 *                              └────── regrade ───┘
 * ```
 */
export const ANSWER_SESSION_TRANSITIONS: Readonly<Record<AnswerSessionStatus, readonly AnswerSessionStatus[]>> = {
  in_progress: ['submitted'],
  submitted: ['graded'],
  graded: ['released', 'submitted'],
  released: [],
};

export function canTransitionSession(from: AnswerSessionStatus, to: AnswerSessionStatus): boolean {
  return ANSWER_SESSION_TRANSITIONS[from]?.includes(to) ?? false;
}

/** 提交策略判定结果。`accept` = 首次提交，`replace` = 覆盖既有提交。 */
export type AnswerSubmitDecision =
  'accept' | 'replace' | 'reject_closed' | 'reject_first_wins' | 'reject_single_winner';

export interface AnswerSubmitContext {
  readonly submitPolicy: AnswerSubmitPolicy;
  readonly activityStatus: AnswerActivityStatus;
  readonly sessionStatus: AnswerSessionStatus;
  /** 该活动是否已有其它已提交会话（仅 `single_winner` 关心）。 */
  readonly hasWinner: boolean;
}

/**
 * 提交策略判定（纯函数，写路径与测试共用同一口径）。
 *
 * - 活动不在 `open`：一律拒绝（`closed`/`archived` 不再收卷）；
 * - `replace`：已提交也可再次覆盖，直到活动关闭；
 * - `first_wins`：首次提交后拒绝覆盖（白板随堂测语义）；
 * - `single_winner`：整个活动只允许一个会话进入 `submitted`（抢答语义）。
 */
export function decideSubmit(ctx: AnswerSubmitContext): AnswerSubmitDecision {
  if (ctx.activityStatus !== 'open') return 'reject_closed';

  const alreadySubmitted = ctx.sessionStatus !== 'in_progress';
  if (!alreadySubmitted) {
    if (ctx.submitPolicy === 'single_winner' && ctx.hasWinner) return 'reject_single_winner';
    return 'accept';
  }

  switch (ctx.submitPolicy) {
    case 'replace':
      return 'replace';
    case 'first_wins':
      return 'reject_first_wins';
    case 'single_winner':
      return 'reject_single_winner';
  }
}

/** 提交判定是否被拒绝，供服务层统一映射错误码。 */
export function isRejectedSubmit(decision: AnswerSubmitDecision): boolean {
  return decision === 'reject_closed' || decision === 'reject_first_wins' || decision === 'reject_single_winner';
}

// ── ID 规则 ────────────────────────────────────────────────────────

/** 新模型主键前缀（`<prefix>_<uuid>`）；投影会话 id 见 `makeProjectedSessionId`。 */
export const ANSWER_ID_PREFIXES = {
  activity: 'aa_',
  item: 'ai_',
  session: 'ans_',
  event: 'aev_',
} as const;

export type AnswerIdEntity = keyof typeof ANSWER_ID_PREFIXES;

function makePrefixedId(entity: AnswerIdEntity, uuid: string): string {
  const trimmed = String(uuid ?? '').trim();
  if (!trimmed) throw new Error(`Answer ${entity} uuid must be non-empty`);
  return `${ANSWER_ID_PREFIXES[entity]}${trimmed}`;
}

export function makeAnswerActivityId(uuid: string): string {
  return makePrefixedId('activity', uuid);
}

export function makeAnswerItemId(uuid: string): string {
  return makePrefixedId('item', uuid);
}

export function makeAnswerSessionId(uuid: string): string {
  return makePrefixedId('session', uuid);
}

export function makeAnswerEventId(uuid: string): string {
  return makePrefixedId('event', uuid);
}

export function isAnswerActivityId(value: string): boolean {
  return typeof value === 'string' && value.startsWith(ANSWER_ID_PREFIXES.activity) && value.length > 3;
}

/** 投影会话 id：`proj:<sourceType>:<nativeSessionId>`，只读、不提供写接口（计划 §4.4）。 */
export const PROJECTED_SESSION_PREFIX = 'proj:';

export function makeProjectedSessionId(sourceType: AnswerSourceType, nativeSessionId: string): string {
  const native = String(nativeSessionId ?? '').trim();
  if (!native) throw new Error('Projected session native id must be non-empty');
  return `${PROJECTED_SESSION_PREFIX}${sourceType}:${native}`;
}

export type ParsedAnswerSessionId =
  | { readonly kind: 'native'; readonly uuid: string }
  | { readonly kind: 'projected'; readonly sourceType: AnswerSourceType; readonly nativeId: string };

/**
 * 解析会话 id：
 * - `ans_<uuid>` → native（authoritative 会话）；
 * - `proj:<sourceType>:<nativeId>` → projected（只读投影，nativeId 允许包含 ':'）。
 */
export function parseAnswerSessionId(value: string): ParsedAnswerSessionId | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (value.startsWith(ANSWER_ID_PREFIXES.session)) {
    const uuid = value.slice(ANSWER_ID_PREFIXES.session.length);
    return uuid ? { kind: 'native', uuid } : null;
  }
  if (!value.startsWith(PROJECTED_SESSION_PREFIX)) return null;
  const rest = value.slice(PROJECTED_SESSION_PREFIX.length);
  const idx = rest.indexOf(':');
  if (idx <= 0 || idx === rest.length - 1) return null;
  const sourceType = rest.slice(0, idx);
  if (!isAnswerSourceType(sourceType)) return null;
  return { kind: 'projected', sourceType, nativeId: rest.slice(idx + 1) };
}

// ── 解析与类型守卫 ──────────────────────────────────────────────────

export function isAnswerSourceType(value: string): value is AnswerSourceType {
  return (ANSWER_SOURCE_TYPES as readonly string[]).includes(value);
}

export function isAnswerAdapterId(value: string): value is AnswerAdapterId {
  return (ANSWER_ADAPTERS as readonly string[]).includes(value);
}

export function isAnswerActivityStatus(value: string): value is AnswerActivityStatus {
  return (ANSWER_ACTIVITY_STATUSES as readonly string[]).includes(value);
}

export function isAnswerSessionStatus(value: string): value is AnswerSessionStatus {
  return (ANSWER_SESSION_STATUSES as readonly string[]).includes(value);
}

/** 宽容解析 `reveal_policy_json`：非法 / 缺省一律退回默认（不抛错，避免坏行阻塞读取）。 */
export function parseAnswerRevealPolicy(raw: string | null | undefined): AnswerRevealPolicy {
  if (!raw) return DEFAULT_ANSWER_REVEAL_POLICY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_ANSWER_REVEAL_POLICY;
  }
  if (!parsed || typeof parsed !== 'object') return DEFAULT_ANSWER_REVEAL_POLICY;
  const candidate = parsed as { afterSubmit?: unknown; analysis?: unknown };
  const afterSubmit: AnswerRevealAfterSubmit =
    candidate.afterSubmit === 'score' || candidate.afterSubmit === 'answer_index' ? candidate.afterSubmit : 'none';
  return { afterSubmit, analysis: candidate.analysis === true };
}
