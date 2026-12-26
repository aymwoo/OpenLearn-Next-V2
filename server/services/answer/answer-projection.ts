/**
 * 统一答题通道 · 投影读面（阶段 4）。
 *
 * 投影型来源（抢答 / 测评 / 学案活动 / 课件 / 作业）**不写** `answer_sessions /
 * answer_responses`：旧表仍是事实源，本模块把适配器读出的旧表行翻译成统一 DTO
 * （优化计划 §4.4）。
 *
 * 三条约束：
 * - 投影活动只登记一条绑定（`mode='projection'`），并只在读取时同步 `status` /
 *   `reveal_policy_json` 这类元数据，不写作答数据；
 * - 投影会话 id 固定为 `proj:<sourceType>:<nativeSessionId>`，只读，不提供任何写接口；
 * - 匿名活动的提交在 DTO 层一律 `studentId=null`（与 authoritative 读面同口径）。
 */
import type Database from 'better-sqlite3';
import {
  makeProjectedSessionId,
  parseAnswerRevealPolicy,
  type AnswerActivityDto,
  type AnswerResponseDto,
  type AnswerSessionDto,
  type AnswerSourceType,
} from '../../../packages/core/answer-contract/index.js';
import type { AnswerActivitySummary, AnswerSubmission } from './answer-read.js';
import { ensureAnswerActivityBinding, getAnswerActivityBySource } from './answer-service.js';
import { buzzerProjectionAdapter } from './adapters/buzzer.js';
import { assessmentProjectionAdapter } from './adapters/assessment.js';
import { xueanProjectionAdapter } from './adapters/xuean.js';
import { coursewareProjectionAdapter } from './adapters/courseware.js';
import { surfaceProjectionAdapter } from './adapters/surface.js';
import type { AnswerProjectionAdapter, ProjectedSubmission } from './projection-types.js';

const PROJECTION_ADAPTERS: readonly AnswerProjectionAdapter[] = [
  buzzerProjectionAdapter,
  assessmentProjectionAdapter,
  xueanProjectionAdapter,
  coursewareProjectionAdapter,
  surfaceProjectionAdapter,
];

const PROJECTION_ADAPTER_BY_SOURCE = new Map<AnswerSourceType, AnswerProjectionAdapter>(
  PROJECTION_ADAPTERS.map((adapter) => [adapter.sourceType, adapter]),
);

export function getAnswerProjectionAdapter(sourceType: string): AnswerProjectionAdapter | null {
  return PROJECTION_ADAPTER_BY_SOURCE.get(sourceType as AnswerSourceType) ?? null;
}

export function isAnswerProjectionSource(sourceType: string): boolean {
  return PROJECTION_ADAPTER_BY_SOURCE.has(sourceType as AnswerSourceType);
}

/** 已提交口径（与 authoritative summary 一致：进行中的会话不计入分数/分布）。 */
function isSubmittedStatus(status: string): boolean {
  return status === 'submitted' || status === 'graded' || status === 'released';
}

/**
 * 登记（或同步）一条投影活动绑定。
 *
 * 已存在时只同步 `status` 与 `reveal_policy_json` —— 这两项会随旧表状态变化
 * （测评成绩发布、抢答锁定、作业截止），但不是作答数据，因此允许在读路径刷新。
 * 旧表行不存在时返回 null（路由据此 404，不会凭空造活动）。
 */
export function ensureProjectedAnswerActivity(
  db: Database.Database,
  sourceType: AnswerSourceType,
  sourceId: string,
): AnswerActivityDto | null {
  const adapter = getAnswerProjectionAdapter(sourceType);
  if (!adapter) return null;
  const seed = adapter.resolveActivity(db, sourceId);
  if (!seed) return null;

  const existing = getAnswerActivityBySource(db, sourceType, seed.sourceId);
  if (existing) {
    // 先归一化成契约口径再比较，避免 `{}` 与默认策略的键序差异导致每次读都写库。
    const nextReveal = parseAnswerRevealPolicy(JSON.stringify(seed.revealPolicy));
    const revealChanged =
      existing.reveal.afterSubmit !== nextReveal.afterSubmit || existing.reveal.analysis !== nextReveal.analysis;
    if (existing.status !== seed.status || revealChanged) {
      const now = Date.now();
      db.prepare('UPDATE answer_activities SET status = ?, reveal_policy_json = ?, updated_at = ? WHERE id = ?').run(
        seed.status,
        JSON.stringify(nextReveal),
        now,
        existing.id,
      );
      return { ...existing, status: seed.status, reveal: nextReveal, updatedAt: now };
    }
    return existing;
  }

  const binding = ensureAnswerActivityBinding(db, {
    sourceType,
    sourceId: seed.sourceId,
    title: seed.title,
    mode: 'projection',
    adapter: adapter.adapterId,
    lessonId: seed.lessonId,
    classId: seed.classId,
    classroomSessionId: seed.classroomSessionId,
    runId: seed.runId,
    status: seed.status,
    identityMode: seed.identityMode,
    gradingPolicy: seed.gradingPolicy,
    submitPolicy: seed.submitPolicy,
    revealPolicy: seed.revealPolicy,
    config: seed.config,
    createdBy: seed.createdBy ?? null,
  });
  return binding.ok ? binding.value : null;
}

function collectSubmissions(
  db: Database.Database,
  activity: AnswerActivityDto,
): { adapter: AnswerProjectionAdapter; submissions: ProjectedSubmission[] } | null {
  const adapter = getAnswerProjectionAdapter(activity.sourceType);
  if (!adapter) return null;
  return { adapter, submissions: adapter.collectSubmissions(db, activity) };
}

/** 教师侧聚合（参与 / 完成 / 分布 / 正确率 / 待批改），口径与 authoritative 读面一致。 */
export function buildProjectedAnswerSummary(db: Database.Database, activity: AnswerActivityDto): AnswerActivitySummary {
  const collected = collectSubmissions(db, activity);
  const submissions = collected?.submissions ?? [];
  const submitted = submissions.filter((item) => isSubmittedStatus(item.status));

  const scores = submitted
    .map((item) => item.score)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const averageScore = scores.length > 0 ? scores.reduce((sum, value) => sum + value, 0) / scores.length : null;

  const maxScores = submissions
    .map((item) => item.maxScore)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const maxScore = maxScores.length > 0 ? Math.max(...maxScores) : null;

  const distribution = new Map<string, number>();
  let decided = 0;
  let correct = 0;
  const itemKeys = new Set<string>();
  for (const submission of submitted) {
    for (const response of submission.responses) {
      itemKeys.add(response.itemKey);
      distribution.set(response.itemKey, (distribution.get(response.itemKey) ?? 0) + 1);
      if (response.isCorrect === true || response.isCorrect === false) {
        decided += 1;
        if (response.isCorrect) correct += 1;
      }
    }
  }
  // 未提交的会话也可能有题目登记（学案进度），只用于 totalItems。
  for (const submission of submissions) {
    for (const response of submission.responses) itemKeys.add(response.itemKey);
  }

  return {
    activityId: activity.id,
    sourceType: activity.sourceType,
    adapter: activity.adapter,
    title: activity.title,
    status: activity.status,
    identityMode: activity.identityMode,
    totalItems: itemKeys.size,
    participantCount: submissions.length,
    submittedCount: submitted.length,
    gradedCount: submitted.filter((item) => item.status === 'graded' || item.status === 'released').length,
    needsManualReviewCount: submissions.filter((item) => item.needsManualReview).length,
    averageScore,
    maxScore,
    accuracy: decided > 0 ? correct / decided : null,
    distribution: [...distribution.entries()]
      .map(([itemKey, count]) => ({ itemKey, count }))
      .sort((a, b) => b.count - a.count || a.itemKey.localeCompare(b.itemKey)),
    updatedAt: submissions.reduce((latest, item) => Math.max(latest, item.updatedAt), activity.updatedAt),
  };
}

function toProjectedSessionId(activity: AnswerActivityDto, submission: ProjectedSubmission): string {
  return makeProjectedSessionId(activity.sourceType, submission.nativeSessionId);
}

function toProjectedResponses(activity: AnswerActivityDto, submission: ProjectedSubmission): AnswerResponseDto[] {
  const sessionId = toProjectedSessionId(activity, submission);
  return submission.responses.map((response) => ({
    sessionId,
    itemKey: response.itemKey,
    response: response.response,
    score: response.score ?? null,
    isCorrect: response.isCorrect ?? null,
    feedback: response.feedback ?? null,
    revision: 0,
    updatedAt: submission.updatedAt,
  }));
}

/** 逐生明细；匿名活动的提交强制去标识（与 authoritative 读面同口径）。 */
export function listProjectedAnswerSubmissions(db: Database.Database, activity: AnswerActivityDto): AnswerSubmission[] {
  const submissions = collectSubmissions(db, activity)?.submissions ?? [];
  const anonymous = activity.identityMode === 'anonymous';
  return submissions.map((submission) => ({
    sessionId: toProjectedSessionId(activity, submission),
    studentId: anonymous ? null : submission.studentId,
    attemptNo: submission.attemptNo,
    status: submission.status,
    score: submission.score,
    maxScore: submission.maxScore,
    needsManualReview: submission.needsManualReview === true,
    submittedAt: submission.submittedAt,
    updatedAt: submission.updatedAt,
    responses: toProjectedResponses(activity, submission),
  }));
}

export interface ProjectedAnswerSessionView {
  readonly activity: AnswerActivityDto;
  readonly session: AnswerSessionDto;
  readonly responses: AnswerResponseDto[];
}

/**
 * 读取一条投影会话（`proj:<source>:<nativeId>`）。
 *
 * 只读：返回 DTO 供本人 / 班级 staff 查看与导出定位，不提供写入入口。
 * 找不到旧表行（被删除 / 非投影来源）时返回 null。
 */
export function readProjectedAnswerSession(
  db: Database.Database,
  sourceType: AnswerSourceType,
  nativeSessionId: string,
): ProjectedAnswerSessionView | null {
  const adapter = getAnswerProjectionAdapter(sourceType);
  if (!adapter) return null;
  const sourceId = adapter.resolveSourceIdBySession(db, nativeSessionId);
  if (!sourceId) return null;

  const activity = ensureProjectedAnswerActivity(db, sourceType, sourceId);
  if (!activity) return null;

  const submission = adapter.collectSubmissions(db, activity).find((item) => item.nativeSessionId === nativeSessionId);
  if (!submission) return null;

  const session: AnswerSessionDto = {
    id: makeProjectedSessionId(sourceType, nativeSessionId),
    activityId: activity.id,
    studentId: submission.studentId,
    attemptNo: submission.attemptNo,
    status: submission.status,
    startedAt: submission.startedAt,
    deadlineAt: null,
    submittedAt: submission.submittedAt,
    score: submission.score,
    maxScore: submission.maxScore,
    needsManualReview: submission.needsManualReview === true,
    revision: 0,
    createdAt: submission.startedAt,
    updatedAt: submission.updatedAt,
  };

  return { activity, session, responses: toProjectedResponses(activity, submission) };
}
