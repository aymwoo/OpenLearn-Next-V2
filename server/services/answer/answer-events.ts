/**
 * 统一答题通道 · 事件发布（阶段 3 收口）。
 *
 * 目标：投票 / 结课通票 / 白板随堂测三条通道的答题事件，统一以 `answer.*`
 * 发布到内核事件总线，再由 `server/event-routing.ts` 的声明式路由投递到 Socket。
 *
 * 兼容期约定（优化计划 §6.3）：
 * - 旧事件（`classroom:quick_poll_updated` / `classroom:exit_ticket_submitted` /
 *   `whiteboard-quiz-answered` …）仍由旧路由直发，本模块**不替换**它们；
 * - `answer.*` 只在 `answerChannel.events !== 'legacy'` 时发布，默认全关时
 *   一行事件都不写、一个 socket 帧都不发，行为与现状完全一致；
 * - 载荷只带定位字段（activityId / lessonId / classId / sessionId / status），
 *   不含作答内容与答案键（与 `event-routing.ts` 的脱敏口径一致）。
 */
import type Database from 'better-sqlite3';
import { ANSWER_EVENTS, publishClassroomEventDetached, type AnswerEventType } from '../../classroom-events.js';
import type {
  AnswerActivityDto,
  AnswerAdapterId,
  AnswerEventDto,
  AnswerGradingPolicy,
  AnswerSourceType,
  AnswerSubmitPolicy,
} from '../../../packages/core/answer-contract/index.js';
import { resolveAnswerChannelPolicy } from '../runtime-policies.js';
import { appendAnswerEvent, ensureAnswerActivityBinding, getAnswerActivityBySource } from './answer-service.js';
import { recordAnswerEventPublished } from './answer-metrics.js';

export { ANSWER_EVENTS, type AnswerEventType };

export interface AnswerActivityLocator {
  sourceType: AnswerSourceType;
  sourceId: string;
  title: string;
  adapter?: AnswerAdapterId;
  lessonId?: string | null;
  classId?: string | null;
  classroomSessionId?: string | null;
  gradingPolicy?: AnswerGradingPolicy;
  submitPolicy?: AnswerSubmitPolicy;
  revealPolicy?: Record<string, unknown>;
  config?: Record<string, unknown>;
  now?: number;
}

/**
 * 事件发布前的活动绑定：已存在则复用，不存在则按旧通道对象登记一条。
 *
 * 只有 `events !== legacy` 才允许写库 —— 默认全关时连绑定都不创建，
 * 确保「没开任何开关」的库与阶段 2 完全一致。
 */
export function ensureAnswerActivityForEvent(
  db: Database.Database,
  locator: AnswerActivityLocator,
): AnswerActivityDto | null {
  try {
    const policy = resolveAnswerChannelPolicy(db);
    if (policy.events === 'legacy') return null;

    const existing = getAnswerActivityBySource(db, locator.sourceType, locator.sourceId);
    if (existing) return existing;

    const binding = ensureAnswerActivityBinding(db, {
      sourceType: locator.sourceType,
      sourceId: locator.sourceId,
      title: locator.title,
      adapter: locator.adapter,
      lessonId: locator.lessonId ?? null,
      classId: locator.classId ?? null,
      classroomSessionId: locator.classroomSessionId ?? null,
      gradingPolicy: locator.gradingPolicy,
      submitPolicy: locator.submitPolicy,
      revealPolicy: locator.revealPolicy,
      config: locator.config,
      now: locator.now,
    });
    return binding.ok ? binding.value : null;
  } catch (error) {
    warnPublishFailure(locator.sourceType, error);
    return null;
  }
}

export interface PublishAnswerEventInput {
  activity: AnswerActivityDto;
  type: AnswerEventType;
  sessionId?: string | null;
  studentId?: string | null;
  status?: string | null;
  revision?: number | null;
  actorId?: string | null;
  actorKind?: AnswerEventDto['actorKind'];
  now?: number;
}

/**
 * 追加 `answer_events` 流水并投递 Socket，异常只记日志。
 *
 * 事件表写入与 Socket 投递都不参与旧接口响应：调用方用 `void` 语义调用即可。
 */
export function publishAnswerEvent(db: Database.Database, input: PublishAnswerEventInput): AnswerEventDto | null {
  try {
    const policy = resolveAnswerChannelPolicy(db);
    if (policy.events === 'legacy') return null;

    const payload: Record<string, unknown> = {
      activityId: input.activity.id,
      sourceType: input.activity.sourceType,
      lessonId: input.activity.lessonId,
      classId: input.activity.classId,
      status: input.status ?? input.activity.status,
    };
    if (input.sessionId) payload.sessionId = input.sessionId;
    if (input.studentId) payload.studentId = input.studentId;
    if (typeof input.revision === 'number') payload.revision = input.revision;

    const event = appendAnswerEvent(db, {
      activityId: input.activity.id,
      sessionId: input.sessionId ?? null,
      type: input.type,
      payload,
      actorId: input.actorId ?? null,
      actorKind: input.actorKind ?? 'user',
      now: input.now,
    });

    publishClassroomEventDetached(
      input.type,
      { ...payload, at: event.createdAt },
      {
        source: 'server.answer',
        correlationId: input.activity.id,
      },
    );
    recordAnswerEventPublished(input.type);
    return event;
  } catch (error) {
    warnPublishFailure(input.activity.sourceType, error);
    return null;
  }
}

export interface PublishAnswerSourceEventInput extends Omit<PublishAnswerEventInput, 'activity'> {
  sourceType: AnswerSourceType;
  sourceId: string;
}

/** 按旧通道主键定位活动后发布；活动不存在（开关曾关闭）时静默跳过。 */
export function publishAnswerSourceEvent(
  db: Database.Database,
  input: PublishAnswerSourceEventInput,
): AnswerEventDto | null {
  try {
    const activity = getAnswerActivityBySource(db, input.sourceType, input.sourceId);
    if (!activity) return null;
    return publishAnswerEvent(db, { ...input, activity });
  } catch (error) {
    warnPublishFailure(input.sourceType, error);
    return null;
  }
}

function warnPublishFailure(source: AnswerSourceType, error: unknown): void {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.warn(`[answer-events] source=${source} publish failed (legacy path kept): ${detail}`);
}
