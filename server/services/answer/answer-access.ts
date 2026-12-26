/**
 * 统一答题通道 · 对象级鉴权与字段白名单（阶段 1）。
 *
 * 设计约束（优化计划 §7）：
 * - **不另造轮子**：课堂内活动复用 `authorizeClassroomRead`，课节活动复用
 *   `authorizeLessonStaff` / `authorizeLessonParticipation`，班级活动复用 `authorizeClass`；
 * - **失败关闭**：活动既无课节也无班级边界时，教师侧直接 403（学生侧沿用
 *   `authorizeLessonParticipation` 对「未绑定班级的课节」的既有开放口径）；
 * - **字段白名单**：DTO 里本就没有 `answer_key_json` 与 `anon_key`，投影只再做两件
 *   收窄：不给学生 / 插件看活动创建人；匿名活动不向非管理员返回学生身份。
 */
import type Database from 'better-sqlite3';
import type {
  AnswerActivityDto,
  AnswerResponseDto,
  AnswerSessionDto,
} from '../../../packages/core/answer-contract/index.js';
import {
  actorUserId,
  authorizeClass,
  authorizeClassroomRead,
  authorizeLessonParticipation,
  authorizeLessonStaff,
  isAdministrator,
  isTeacher,
  studentActorId,
  type AccessDecision,
  type AccessSession,
} from '../class-access.js';

/** 调用方身份。`plugin` 分支预留给阶段 5，当前没有插件能拿到该 principal。 */
export type AnswerActor =
  | { readonly kind: 'student'; readonly userId: string; readonly studentId?: string; readonly session: AccessSession }
  | { readonly kind: 'teacher'; readonly userId: string; readonly session: AccessSession }
  | { readonly kind: 'admin'; readonly userId: string; readonly session: AccessSession }
  | { readonly kind: 'plugin'; readonly pluginId: string; readonly capabilities: ReadonlySet<string> };

/** 由既有 HTTP 会话派生答题通道 actor（角色口径与 `resolveSessionRole` 一致）。 */
export function answerActorFromSession(session: AccessSession | null | undefined): AnswerActor | null {
  if (!session) return null;
  const userId = actorUserId(session) ?? '';
  if (isAdministrator(session)) return { kind: 'admin', userId, session };
  if (isTeacher(session)) return { kind: 'teacher', userId, session };
  return { kind: 'student', userId, studentId: studentActorId(session) ?? undefined, session };
}

function sessionOf(actor: AnswerActor): AccessSession | null {
  return actor.kind === 'plugin' ? null : actor.session;
}

/**
 * 活动级「教师面」鉴权：按活动挂载边界选最贴近的既有判定链。
 *
 * 无任何边界的活动（既无课节也无班级）一律 403 —— 宁可在阶段 2 补显式授权，
 * 也不要让一个孤立活动默认对全体教师可见。
 */
export function authorizeAnswerActivityStaff(
  db: Database.Database,
  actor: AnswerActor,
  activity: AnswerActivityDto,
): AccessDecision {
  if (actor.kind === 'admin') return { ok: true, level: 'admin' };
  if (actor.kind === 'plugin') return { ok: false, status: 403, error: 'Forbidden' };
  if (actor.kind === 'student') return { ok: false, status: 403, error: 'Forbidden' };

  const session = sessionOf(actor);
  // 课件 `:global` 没有课节 / 班级边界，按上传者放行（迁移 089 的 courseware.uploader_id）。
  if (activity.sourceType === 'courseware' && activity.createdBy && activity.createdBy === actor.userId) {
    return { ok: true, level: 'teacher' };
  }
  if (activity.classroomSessionId && activity.lessonId) {
    return authorizeClassroomRead(db, session, activity.lessonId, {
      actorId: actor.userId,
      sessionRow: {
        id: activity.classroomSessionId,
        lesson_id: activity.lessonId,
        class_id: activity.classId,
        teacher_id: null,
      },
    });
  }
  if (activity.lessonId) return authorizeLessonStaff(db, session, activity.lessonId);
  if (activity.classId) return authorizeClass(db, session, activity.classId, 'staff');
  return { ok: false, status: 403, error: 'Forbidden' };
}

/**
 * 活动级「读取」鉴权：
 * - 教师 / 管理员与 staff 判定同口径（跨班旁听一律拒绝）；
 * - 学生必须属于该课节 / 班级；`draft` 活动对未开放者不可见；
 * - 插件只能读自己创建的 activity（更细的能力校验在阶段 5 补）。
 */
export function authorizeAnswerActivityRead(
  db: Database.Database,
  actor: AnswerActor,
  activity: AnswerActivityDto,
): AccessDecision {
  if (actor.kind === 'admin') return { ok: true, level: 'admin' };
  if (actor.kind === 'plugin') {
    return activity.pluginId && activity.pluginId === actor.pluginId
      ? { ok: true, level: 'teacher' }
      : { ok: false, status: 403, error: 'Forbidden' };
  }
  if (actor.kind === 'teacher') {
    return authorizeAnswerActivityStaff(db, actor, activity);
  }

  if (activity.status === 'draft') return { ok: false, status: 403, error: 'Forbidden' };
  const session = sessionOf(actor);
  if (activity.lessonId) return authorizeLessonParticipation(db, session, activity.lessonId);
  if (activity.classId) return authorizeClass(db, session, activity.classId, 'member');
  // 未绑定课节 / 班级的全局活动：没有边界可校验，已登录学生可读描述（不含答案）。
  return { ok: true, level: 'student' };
}

/** 会话级鉴权：学生只能读自己；教师需有该活动的 staff 权限；匿名会话按匿名键比对。 */
export function authorizeAnswerSessionActor(
  db: Database.Database,
  actor: AnswerActor,
  session: AnswerSessionDto,
  activity: AnswerActivityDto,
): AccessDecision {
  if (actor.kind === 'admin') return { ok: true, level: 'admin' };
  if (actor.kind === 'plugin') return { ok: false, status: 403, error: 'Forbidden' };
  if (actor.kind === 'teacher') return authorizeAnswerActivityStaff(db, actor, activity);
  if (!actor.studentId || session.studentId !== actor.studentId) {
    return { ok: false, status: 403, error: 'Forbidden' };
  }
  return { ok: true, level: 'student' };
}

// ── 字段投影 ────────────────────────────────────────────────────────

/**
 * 活动投影：学生 / 插件不返回活动创建人（教师身份），其余字段一致。
 * DTO 本身没有答案键字段，因此这里不需要（也无法）裁剪答案。
 */
export function projectAnswerActivityFor(actor: AnswerActor, activity: AnswerActivityDto): AnswerActivityDto {
  if (actor.kind === 'student' || actor.kind === 'plugin') return { ...activity, createdBy: null };
  return activity;
}

/**
 * 会话投影：匿名活动对非管理员隐藏 `studentId`（`anon_key` 从不在 DTO 中）。
 * 教师 / 管理员看到的会话 id 仍可用于批改与导出定位。
 */
export function projectAnswerSessionFor(
  actor: AnswerActor,
  session: AnswerSessionDto,
  activity: AnswerActivityDto,
): AnswerSessionDto {
  if (activity.identityMode === 'anonymous' && actor.kind !== 'admin') return { ...session, studentId: null };
  return session;
}

export interface AnswerSessionView {
  readonly session: AnswerSessionDto;
  readonly responses: AnswerResponseDto[];
}

/**
 * 提交后可见性裁剪（计划 §4.2 `reveal_policy_json`）：
 * - `none`：学生看不到分数，也看不到对错；
 * - `score`：只看到分数，不暴露逐题对错；
 * - `answer_index`：分数与对错都可见（白板随堂测现状）。
 *
 * 教师 / 管理员始终看全量；`analysis` 只影响解析文案，本层 DTO 不含答案键，
 * 因此无需额外裁剪。
 */
export function applyAnswerRevealPolicyFor(
  actor: AnswerActor,
  activity: AnswerActivityDto,
  session: AnswerSessionDto,
  responses: AnswerResponseDto[],
): AnswerSessionView {
  if (actor.kind === 'teacher' || actor.kind === 'admin') return { session, responses };

  const afterSubmit = activity.reveal.afterSubmit;
  if (afterSubmit === 'answer_index') return { session, responses };

  const hideScore = afterSubmit === 'none';
  return {
    session: hideScore ? { ...session, score: null } : session,
    responses: responses.map((response) => ({
      ...response,
      score: hideScore ? null : response.score,
      isCorrect: null,
    })),
  };
}
