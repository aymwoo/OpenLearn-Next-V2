/**
 * Classroom Activities Plugin
 *
 * 为 `packages/activity-ecosystem/default-providers.ts` 里 6 个只有
 * `commandType`、没有 handler 的官方活动补齐真实创建逻辑：
 *   quiz.create / vote.create / poll.create / discussion.create /
 *   grouping.create / competition.create
 *
 * 设计约束（与 issue IL1CGB 一致）：
 *  1. 薄封装：handler 只做「创建实例 + 写对应业务表 + 返回 id」。
 *     作答、判分、统计、实时广播继续走各自既有链路，这里不重复。
 *  2. 插件 id 用 `@openlearn/` 前缀 —— `wrapCommandBus` 对 kernel plugin
 *     不加命名空间前缀，命令名才能与 provider 派发的 `vote.create` 对齐。
 *  3. 不注册 ActionDescriptor：`registerOfficialActivities()` 已为这 6 个
 *     命令注册了 `activity_ai_official_*`，重复注册会触发 owner 冲突告警。
 *  4. 表结构与 `server/routes/classroom.ts`、`server/services/*` 保持一致；
 *     阶段 3 再抽公共 service 消除双写。
 */
import { v7 as uuidv7 } from 'uuid';
import { IDatabaseToken } from '@openlearn/plugin-sdk';
import type { PluginContext } from '@openlearn/plugin-sdk';

type Payload = Record<string, unknown>;

interface DbStatement {
  run(...args: unknown[]): unknown;
  get(...args: unknown[]): unknown;
  all(...args: unknown[]): unknown[];
}

interface DbLike {
  prepare(sql: string): DbStatement;
}

const POLL_QUESTION_TYPES = new Set(['ABCD', 'TF', 'CUSTOM']);

/** 参数错误：kernel 会把带 status 的 Error 映射为对应 HTTP 码。 */
function badRequest(message: string): never {
  const err = new Error(message) as Error & { status?: number };
  err.status = 400;
  throw err;
}

function forbidden(message: string): never {
  const err = new Error(message) as Error & { status?: number };
  err.status = 403;
  throw err;
}

function parseActor(actorId?: string): { userId: string; role: string } | null {
  const match = /^user:([^:]+):(.+)$/.exec(String(actorId || ''));
  return match ? { userId: match[1], role: match[2] } : null;
}

function actorUserId(actorId?: string): string {
  return parseActor(actorId)?.userId ?? String(actorId || 'system');
}

/** 无 `user:` 前缀（系统 / Agent）或教师、管理员视为特权调用者。 */
function assertStaff(actorId: string | undefined, action: string): void {
  const actor = parseActor(actorId);
  if (!actor) return;
  if (actor.role === 'teacher' || actor.role === 'administrator' || actor.role === 'admin') return;
  forbidden(`Access Denied: only teachers can ${action}`);
}

function optString(payload: Payload, key: string): string | undefined {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text.length > 0 ? text : undefined;
}

function requireString(payload: Payload, key: string): string {
  const value = optString(payload, key);
  if (!value) badRequest(`Missing required field: ${key}`);
  return value;
}

function stringArray(payload: Payload, key: string): string[] {
  const value = payload[key];
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item)).filter((item) => item.length > 0);
}

/** 按 lesson 解析所属班级：优先显式参数 → 活跃 session → 课表。 */
function resolveClassId(db: DbLike, lessonId: string, explicit?: string): string | null {
  if (explicit) return explicit;
  const session = db
    .prepare(
      `SELECT class_id FROM classroom_sessions
       WHERE lesson_id = ? AND ended_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(lessonId) as { class_id?: string | null } | undefined;
  if (session?.class_id) return session.class_id;
  const scheduled = db.prepare('SELECT class_id FROM schedules WHERE lesson_id = ? LIMIT 1').get(lessonId) as
    { class_id?: string | null } | undefined;
  return scheduled?.class_id ?? null;
}

/** 复用未结束的课堂 session，没有则按现有字段口径新建一条。 */
function ensureSession(
  db: DbLike,
  lessonId: string,
  teacherId: string,
  classId: string | null,
  now: number,
): { sessionId: string; classId: string | null } {
  const existing = db
    .prepare(
      `SELECT id, class_id FROM classroom_sessions
       WHERE lesson_id = ? AND ended_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(lessonId) as { id: string; class_id?: string | null } | undefined;
  if (existing) {
    return { sessionId: existing.id, classId: existing.class_id ?? classId };
  }
  const sessionId = `sess-${uuidv7()}`;
  db.prepare(
    `INSERT INTO classroom_sessions (id, lesson_id, class_id, teacher_id, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(sessionId, lessonId, classId, teacherId, now);
  return { sessionId, classId };
}

/**
 * vote / poll 共用：关闭同课节旧投票 → 新建 poll。
 * 与 `classroomSessionService.createQuickPoll` 保持同一张表、同一套字段语义。
 */
function createPoll(
  db: DbLike,
  payload: Payload,
  actorId: string,
  defaults: { questionType: string; title: string; options: string[] },
): { pollId: string; sessionId: string; lessonId: string } {
  const lessonId = requireString(payload, 'lessonId');
  const requestedType = optString(payload, 'questionType') ?? defaults.questionType;
  if (!POLL_QUESTION_TYPES.has(requestedType)) {
    badRequest(`Unsupported questionType: ${requestedType}`);
  }
  const options = stringArray(payload, 'options');
  const finalOptions = options.length > 0 ? options : defaults.options;
  if (finalOptions.length < 2) badRequest('options must contain at least 2 entries');
  const title = optString(payload, 'title') ?? defaults.title;
  const correctOption = optString(payload, 'correctOption');
  const classId = resolveClassId(db, lessonId, optString(payload, 'classId'));
  const now = Date.now();
  const { sessionId } = ensureSession(db, lessonId, actorUserId(actorId), classId, now);

  db.prepare(
    `UPDATE classroom_quick_polls SET status = 'CLOSED'
     WHERE lesson_id = ? AND status = 'ACTIVE'`,
  ).run(lessonId);

  const pollId = `poll-${uuidv7()}`;
  db.prepare(
    `INSERT INTO classroom_quick_polls
       (id, session_id, lesson_id, question_type, title, options_json, correct_option, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`,
  ).run(pollId, sessionId, lessonId, requestedType, title, JSON.stringify(finalOptions), correctOption ?? null, now);

  return { pollId, sessionId, lessonId };
}

/**
 * grouping：从班级名单按策略生成小组。
 * 与 `classroom_collab_whiteboards` 的持久化口径一致（(lesson_id, class_id) 唯一）。
 */
function buildGroups(
  members: string[],
  strategy: string,
  groupSize: number,
  numberOfGroups: number,
): Array<{ id: string; name: string; memberIds: string[] }> {
  if (members.length === 0) return [];
  const shuffled = strategy === 'random' ? [...members].sort(() => Math.random() - 0.5) : [...members];
  const count =
    strategy === 'random'
      ? Math.max(1, Math.min(numberOfGroups, shuffled.length))
      : Math.max(1, Math.ceil(shuffled.length / Math.max(1, groupSize)));
  const groups: Array<{ id: string; name: string; memberIds: string[] }> = [];
  for (let index = 0; index < count; index += 1) {
    const chunk =
      strategy === 'random'
        ? shuffled.filter((_, memberIndex) => memberIndex % count === index)
        : shuffled.slice(index * groupSize, (index + 1) * groupSize);
    groups.push({
      id: `grp_${uuidv7()}`,
      name: `第 ${index + 1} 小组`,
      memberIds: chunk,
    });
  }
  return groups;
}

export const ClassroomActivitiesPlugin = {
  manifest: {
    id: '@openlearn/plugin-classroom-activities',
    name: '课堂活动命令插件',
    version: '1.0.0',
    main: 'index.js',
    requires: ['@openlearn/core:ICommandBusService@^1.0.0', '@openlearn/core:IDatabase@^1.0.0'],
    capabilitiesProposed: ['lesson:write', 'management:write'],
    engines: { openlearn: '>=0.2.5' },
  },

  activate: async (ctx: PluginContext) => {
    const commandBus = ctx.services.commandBus;
    const db = (await ctx.resolve(IDatabaseToken)) as DbLike;

    // 让激活可重复调用（DB 恢复 / 内核 bootstrap 都可能重复触发）。
    const OWNED_COMMANDS = [
      'quiz.create',
      'vote.create',
      'poll.create',
      'discussion.create',
      'grouping.create',
      'competition.create',
    ];
    for (const type of OWNED_COMMANDS) {
      commandBus.unregisterHandler(type);
    }

    // ── quiz.create ──────────────────────────────────────────────────────
    await commandBus.registerHandler('quiz.create', {
      async execute(command) {
        const payload = (command.payload ?? {}) as Payload;
        assertStaff(command.actorId, 'create a quiz');
        const lessonId = requireString(payload, 'lessonId');
        const classId = resolveClassId(db, lessonId, optString(payload, 'classId'));
        const now = Date.now();
        const owner = actorUserId(command.actorId);

        const existingAssessmentId = optString(payload, 'assessmentId');
        if (existingAssessmentId) {
          const assessment = db.prepare('SELECT id FROM assessments WHERE id = ?').get(existingAssessmentId) as
            { id: string } | undefined;
          if (!assessment) badRequest(`Assessment not found: ${existingAssessmentId}`);
          if (!classId) badRequest('classId is required to publish a quiz to a class');
          const assignmentId = `aa-${uuidv7()}`;
          db.prepare(
            `INSERT INTO assessment_assignments
               (id, assessment_id, class_id, lesson_id, status, created_by, created_at)
             VALUES (?, ?, ?, ?, 'open', ?, ?)`,
          ).run(assignmentId, existingAssessmentId, classId, lessonId, owner, now);
          return { assessmentId: existingAssessmentId, assignmentId, lessonId, classId };
        }

        const assessmentId = `as-${uuidv7()}`;
        db.prepare(
          `INSERT INTO assessments
             (id, kind, title, owner_id, settings_json, status, created_at, updated_at)
           VALUES (?, 'quiz', ?, ?, '{}', 'draft', ?, ?)`,
        ).run(assessmentId, optString(payload, 'title') ?? '课堂测验', owner, now, now);

        const questions = Array.isArray(payload.questions) ? (payload.questions as Payload[]) : [];
        questions.forEach((question, index) => {
          const itemId = `ai-${uuidv7()}`;
          const stem = optString(question, 'stem') ?? `第 ${index + 1} 题`;
          const type = optString(question, 'type') ?? 'single_choice';
          const answerKey = question.answerKey ?? question.answer_key_json ?? null;
          db.prepare(
            `INSERT INTO assessment_items
               (id, assessment_id, sort_order, type, stem, config_json, answer_key_json, max_score)
             VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`,
          ).run(
            itemId,
            assessmentId,
            index,
            type,
            stem,
            answerKey === null ? null : JSON.stringify(answerKey),
            Number(question.maxScore ?? 1),
          );
        });

        return { assessmentId, lessonId, classId, itemCount: questions.length };
      },
    });

    // ── vote.create ──────────────────────────────────────────────────────
    await commandBus.registerHandler('vote.create', {
      async execute(command) {
        const payload = (command.payload ?? {}) as Payload;
        assertStaff(command.actorId, 'start a vote');
        return createPoll(db, payload, command.actorId, {
          questionType: 'ABCD',
          title: '课堂极速投票',
          options: ['A', 'B', 'C', 'D'],
        });
      },
    });

    // ── poll.create ──────────────────────────────────────────────────────
    await commandBus.registerHandler('poll.create', {
      async execute(command) {
        const payload = (command.payload ?? {}) as Payload;
        assertStaff(command.actorId, 'start a poll');
        return createPoll(db, payload, command.actorId, {
          questionType: 'CUSTOM',
          title: '课堂投票',
          options: [],
        });
      },
    });

    // ── discussion.create ────────────────────────────────────────────────
    await commandBus.registerHandler('discussion.create', {
      async execute(command) {
        const payload = (command.payload ?? {}) as Payload;
        assertStaff(command.actorId, 'create a discussion');
        const lessonId = requireString(payload, 'lessonId');
        const title = optString(payload, 'title') ?? '课堂讨论';
        const topic = optString(payload, 'topic') ?? '';
        const allowReply = payload.allowReply === undefined ? true : Boolean(payload.allowReply);
        const now = Date.now();

        const orderRow = db
          .prepare('SELECT COALESCE(MAX(order_index), -1) AS max_order FROM lesson_activities WHERE lesson_id = ?')
          .get(lessonId) as { max_order: number } | undefined;
        const orderIndex = Number(orderRow?.max_order ?? -1) + 1;
        const activityId = `act-${uuidv7()}`;
        db.prepare(
          `INSERT INTO lesson_activities
             (id, lesson_id, order_index, type, title, config_json, required, visible, created_at, updated_at)
           VALUES (?, ?, ?, 'discussion', ?, ?, 1, 1, ?, ?)`,
        ).run(activityId, lessonId, orderIndex, title, JSON.stringify({ topic, allowReply }), now, now);

        const initialPost = optString(payload, 'initialPost');
        let seedPostId: string | null = null;
        if (initialPost) {
          seedPostId = `disc-${uuidv7()}`;
          db.prepare(
            `INSERT INTO lesson_discussions (id, activity_id, author_id, content, parent_id, created_at)
             VALUES (?, ?, ?, ?, NULL, ?)`,
          ).run(seedPostId, activityId, actorUserId(command.actorId), initialPost, now);
        }

        return { activityId, lessonId, seedPostId };
      },
    });

    // ── grouping.create ──────────────────────────────────────────────────
    await commandBus.registerHandler('grouping.create', {
      async execute(command) {
        const payload = (command.payload ?? {}) as Payload;
        assertStaff(command.actorId, 'create groups');
        const lessonId = requireString(payload, 'lessonId');
        const classId = resolveClassId(db, lessonId, optString(payload, 'classId'));
        if (!classId) badRequest('classId is required for grouping');
        const strategy = optString(payload, 'strategy') ?? 'auto';
        if (!['auto', 'random', 'manual'].includes(strategy)) {
          badRequest(`Unsupported grouping strategy: ${strategy}`);
        }
        const now = Date.now();

        let groups: Array<{ id: string; name: string; memberIds: string[] }>;
        if (Array.isArray(payload.groups)) {
          groups = (payload.groups as Payload[]).map((group, index) => ({
            id: optString(group, 'id') ?? `grp_${uuidv7()}`,
            name: optString(group, 'name') ?? `第 ${index + 1} 小组`,
            memberIds: stringArray(group, 'memberIds'),
          }));
        } else {
          const rows = db.prepare('SELECT student_id FROM class_students WHERE class_id = ?').all(classId) as Array<{
            student_id: string;
          }>;
          const members = rows.map((row) => row.student_id);
          groups = buildGroups(members, strategy, Number(payload.groupSize ?? 4), Number(payload.numberOfGroups ?? 2));
        }

        const existing = db
          .prepare('SELECT id FROM classroom_collab_whiteboards WHERE lesson_id = ? AND class_id = ?')
          .get(lessonId, classId) as { id: string } | undefined;
        const whiteboardId = existing?.id ?? `cbw-${uuidv7()}`;
        if (existing) {
          db.prepare(
            `UPDATE classroom_collab_whiteboards
               SET grouping_strategy = ?, groups_json = ?, updated_by = ?, updated_at = ?
             WHERE id = ?`,
          ).run(strategy, JSON.stringify(groups), actorUserId(command.actorId), now, whiteboardId);
        } else {
          db.prepare(
            `INSERT INTO classroom_collab_whiteboards
               (id, lesson_id, class_id, grouping_strategy, groups_json, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(whiteboardId, lessonId, classId, strategy, JSON.stringify(groups), actorUserId(command.actorId), now);
        }

        return { whiteboardId, lessonId, classId, strategy, groupCount: groups.length, groups };
      },
    });

    // ── competition.create ───────────────────────────────────────────────
    // 无独立业务表：落运行实例（activity_runs），后续再补赛制/计分。
    await commandBus.registerHandler('competition.create', {
      async execute(command) {
        const payload = (command.payload ?? {}) as Payload;
        assertStaff(command.actorId, 'create a competition');
        const lessonId = requireString(payload, 'lessonId');
        const classId = resolveClassId(db, lessonId, optString(payload, 'classId'));
        const now = Date.now();
        const runId = `run-${uuidv7()}`;
        const title = optString(payload, 'title') ?? '课堂竞赛';
        db.prepare(
          `INSERT INTO activity_runs
             (id, activity_id, provider_id, lesson_id, class_id, state, actor_id, started_at, payload_json)
           VALUES (?, 'provider:official_competition', 'official', ?, ?, 'running', ?, ?, ?)`,
        ).run(
          runId,
          lessonId,
          classId,
          command.actorId ?? null,
          now,
          JSON.stringify({
            title,
            durationSec: Number(payload.durationSec ?? 0),
            metric: optString(payload, 'metric') ?? 'points',
            groupMode: Boolean(payload.groupMode ?? false),
          }),
        );
        return { runId, lessonId, classId, title };
      },
    });
  },
};
