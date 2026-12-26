/**
 * 统一答题通道 · 投影适配器契约（阶段 4）。
 *
 * 投影（`mode='projection'`）不写 `answer_sessions / answer_responses`：
 * 旧表仍是事实源，适配器只在读取时把旧表行翻译成统一 DTO（优化计划 §4.4）。
 *
 * 本文件只放**类型**，避免 `answer-projection.ts（注册表）→ adapters/* → 注册表`
 * 形成运行时循环依赖；适配器只从这里取类型，运行时依赖一律指向 `answer-service`。
 */
import type Database from 'better-sqlite3';
import type {
  AnswerActivityDto,
  AnswerActivityStatus,
  AnswerAdapterId,
  AnswerGradingPolicy,
  AnswerIdentityMode,
  AnswerSessionStatus,
  AnswerSourceType,
  AnswerSubmitPolicy,
} from '../../../packages/core/answer-contract/index.js';

/** 适配器从旧表读出的活动元数据；`sourceId` 必须与请求的旧通道主键一致。 */
export interface ProjectedActivitySeed {
  readonly sourceId: string;
  readonly title: string;
  readonly lessonId: string | null;
  readonly classId: string | null;
  readonly classroomSessionId: string | null;
  readonly runId: string | null;
  readonly status: AnswerActivityStatus;
  readonly identityMode: AnswerIdentityMode;
  readonly gradingPolicy: AnswerGradingPolicy;
  readonly submitPolicy: AnswerSubmitPolicy;
  readonly revealPolicy: Record<string, unknown>;
  readonly config: Record<string, unknown>;
  /** 旧表里可判定的创建者（目前仅课件 uploader_id）；用于无课节/班级时的教师侧鉴权。 */
  readonly createdBy?: string | null;
}

/** 投影出来的单题作答（字段与 `answer_responses` 对齐，但不落库）。 */
export interface ProjectedResponse {
  readonly itemKey: string;
  readonly response: unknown;
  readonly score?: number | null;
  readonly isCorrect?: boolean | null;
  readonly feedback?: string | null;
}

/** 投影出来的「一条会话」（旧表的 attempt / progress / winner 等）。 */
export interface ProjectedSubmission {
  /** 旧表原生会话主键；用于生成 `proj:<source>:<nativeId>`，不落新表。 */
  readonly nativeSessionId: string;
  readonly studentId: string | null;
  readonly attemptNo: number;
  readonly status: AnswerSessionStatus;
  readonly startedAt: number;
  readonly submittedAt: number | null;
  readonly score: number | null;
  readonly maxScore: number | null;
  readonly needsManualReview?: boolean;
  readonly updatedAt: number;
  readonly responses: readonly ProjectedResponse[];
}

export interface AnswerProjectionAdapter {
  readonly sourceType: AnswerSourceType;
  readonly adapterId: AnswerAdapterId;
  /** 按旧通道主键解析活动元数据；旧行不存在返回 null（路由据此 404）。 */
  resolveActivity(db: Database.Database, sourceId: string): ProjectedActivitySeed | null;
  /** 读取该活动在旧表里的全部作答行（调用方负责鉴权与去标识）。 */
  collectSubmissions(db: Database.Database, activity: AnswerActivityDto): ProjectedSubmission[];
  /** 投影会话 id 的 `nativeId` → 活动 `source_id`；无法定位返回 null。 */
  resolveSourceIdBySession(db: Database.Database, nativeSessionId: string): string | null;
}
