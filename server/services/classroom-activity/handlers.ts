/**
 * 课堂互动运行层 · 内置活动处理器（Issue IL1C2T 阶段 2/3）。
 *
 * 每个处理器只做两件事：
 * 1. 告诉 Cockpit「本课有哪些这类活动可发起」（`listAvailable` / `validateStart`）；
 * 2. 把运行窗口内的作答读成统一的 `blocks`（只读聚合，不搬个体原文）。
 *
 * 新增活动（含插件活动）只要注册一个处理器，就能复用 Cockpit 的发起面板、
 * 大屏的通用卡片与学生端的活动卡槽位 —— Cockpit 与 Stage 不认识具体类型。
 */
import type { Database as BetterSqliteDatabase } from 'better-sqlite3';
import type {
  ActivityAggregate,
  HandlerStartContext,
  ActivityBlock,
  ActivityRunRow,
  ClassroomActivityHandler,
  ClassroomActivityOption,
  SurveyQuestionAggregate,
  SurveyQuestionConfig,
} from './types.js';
import { registerClassroomActivityHandler } from './types.js';
import { buildWordCloud, sanitizeCuratedText } from './text.js';

const ACTIVE_STATES = new Set(['running', 'paused']);

interface RunPayload {
  activityType?: string;
  activityTitle?: string;
  durationSeconds?: number | null;
  assignmentId?: string | null;
  prompt?: string;
  curated?: { id: string; text: string; pickedAt: number }[];
}

export function readRunPayload(row: Pick<ActivityRunRow, 'payload_json'>): RunPayload {
  if (!row.payload_json) return {};
  try {
    const parsed = JSON.parse(row.payload_json) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as RunPayload) : {};
  } catch {
    return {};
  }
}

export interface RunWindow {
  durationSeconds: number | null;
  endsAt: number | null;
  expired: boolean;
  /** 聚合下界（含）：运行开始时刻。 */
  from: number;
  /** 聚合上界（含）：结束时刻，未结束时为 now。 */
  to: number;
}

export function readRunWindow(
  row: Pick<ActivityRunRow, 'started_at' | 'payload_json' | 'state' | 'ended_at'>,
): RunWindow {
  const payload = readRunPayload(row);
  const durationSeconds =
    typeof payload.durationSeconds === 'number' && payload.durationSeconds > 0 ? payload.durationSeconds : null;
  const endsAt = durationSeconds ? row.started_at + durationSeconds * 1000 : null;
  const ended = !ACTIVE_STATES.has(row.state);
  const expired = ended || (endsAt !== null && Date.now() >= endsAt);
  const to = typeof row.ended_at === 'number' ? row.ended_at : Date.now();
  return { durationSeconds, endsAt, expired, from: row.started_at, to };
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

function localIdOf(activityId: string, prefix: string): string {
  return activityId.startsWith(prefix) ? activityId.slice(prefix.length) : activityId;
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function parseSurveyConfig(configJson: string | null | undefined): SurveyQuestionConfig[] {
  const config = parseJsonObject(configJson);
  const rawQuestions = Array.isArray(config.questions) ? config.questions : [];
  const questions: SurveyQuestionConfig[] = [];
  rawQuestions.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const record = item as Record<string, unknown>;
    const type: SurveyQuestionConfig['type'] =
      record.type === 'multiple' || record.type === 'text' ? record.type : 'single';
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

export interface FormFieldConfig {
  id: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'checkbox';
  options: string[];
  required: boolean;
}

export function parseFormConfig(configJson: string | null | undefined): FormFieldConfig[] {
  const config = parseJsonObject(configJson);
  const rawFields = Array.isArray(config.fields) ? config.fields : [];
  return rawFields.map((item, index) => {
    const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const rawType = record.type;
    const type: FormFieldConfig['type'] =
      rawType === 'textarea' || rawType === 'number' || rawType === 'select' || rawType === 'checkbox'
        ? rawType
        : 'text';
    return {
      id: typeof record.id === 'string' && record.id ? record.id : `f${index + 1}`,
      label: typeof record.label === 'string' ? record.label : '',
      type,
      options: Array.isArray(record.options)
        ? record.options.filter((option): option is string => typeof option === 'string')
        : [],
      required: record.required === true,
    };
  });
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

function readXueanActivity(
  db: BetterSqliteDatabase,
  localId: string,
): { id: string; lesson_id: string; type: string; title: string; visible: number; config_json: string | null } | null {
  try {
    const row = db
      .prepare('SELECT id, lesson_id, type, title, visible, config_json FROM lesson_activities WHERE id = ?')
      .get(localId) as
      | { id: string; lesson_id: string; type: string; title: string; visible: number; config_json: string | null }
      | undefined;
    return row ?? null;
  } catch {
    return null;
  }
}

interface ProgressRow {
  student_id: string;
  status: string;
  verified: number;
  submission_json: string | null;
}

function readProgressRows(db: BetterSqliteDatabase, run: ActivityRunRow, localId: string): ProgressRow[] {
  const window = readRunWindow(run);
  try {
    if (run.class_id) {
      return db
        .prepare(
          `SELECT ap.student_id, ap.status, ap.verified, ap.submission_json
             FROM activity_progress ap
             JOIN class_students cs ON cs.class_id = ? AND cs.student_id = ap.student_id
            WHERE ap.activity_id = ?
              AND ap.last_activity_at IS NOT NULL
              AND ap.last_activity_at >= ?
              AND ap.last_activity_at <= ?`,
        )
        .all(run.class_id, localId, window.from, window.to) as ProgressRow[];
    }
    return db
      .prepare(
        `SELECT ap.student_id, ap.status, ap.verified, ap.submission_json
           FROM activity_progress ap
          WHERE ap.activity_id = ?
            AND ap.last_activity_at IS NOT NULL
            AND ap.last_activity_at >= ?
            AND ap.last_activity_at <= ?`,
      )
      .all(localId, window.from, window.to) as ProgressRow[];
  } catch {
    return [];
  }
}

function completedCount(rows: ProgressRow[]): number {
  return rows.filter((row) => row.verified === 1 || row.status === 'submitted' || row.status === 'graded').length;
}

function baseAggregate(
  db: BetterSqliteDatabase,
  run: ActivityRunRow,
  activityTitle: string,
  activityType: string,
): ActivityAggregate {
  const window = readRunWindow(run);
  return {
    runId: run.id,
    activityId: run.activity_id,
    activityType,
    activityTitle,
    participants: 0,
    completed: 0,
    totalStudents: countClassStudents(db, run.class_id),
    startedAt: run.started_at,
    endsAt: window.endsAt,
    expired: window.expired,
    prompt: readRunPayload(run).prompt ?? '',
    blocks: [],
    questions: [],
  };
}

// ── 学案问卷 survey ──────────────────────────────────────────────────────────

const surveyHandler: ClassroomActivityHandler = {
  type: 'survey',
  label: { zh: '问卷 / 调查', en: 'Survey' },
  runnable: true,
  listAvailable(db, ctx) {
    return listXueanActivities(db, ctx.lessonId, ['survey']);
  },
  validateStart(db, ctx) {
    return validateXueanStart(db, ctx, 'survey');
  },
  aggregate(db, run) {
    const localId = localIdOf(run.activity_id, 'xuean:');
    const activity = readXueanActivity(db, localId);
    const questions = parseSurveyConfig(activity?.config_json);
    const rows = readProgressRows(db, run, localId);
    const answersByStudent = rows.map((row) => readSubmittedAnswers(row.submission_json));
    const aggregate = baseAggregate(db, run, activity?.title ?? '', 'survey');

    const questionAggregates: SurveyQuestionAggregate[] = questions.map((question) => {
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

    const blocks: ActivityBlock[] = questionAggregates.map((question) => {
      const title = question.title || question.id;
      if (question.type === 'text') {
        return {
          kind: 'count',
          id: question.id,
          title,
          count: question.answered ?? 0,
          unit: 'answers',
        };
      }
      const total = rows.length;
      return {
        kind: 'distribution',
        id: question.id,
        title,
        multiple: question.type === 'multiple',
        options: (question.options || []).map((label) => {
          const count = question.distribution?.[label] ?? 0;
          return { label, count, share: total > 0 ? Math.round((count / total) * 100) : 0 };
        }),
      };
    });

    return {
      ...aggregate,
      participants: rows.length,
      completed: completedCount(rows),
      blocks,
      questions: questionAggregates,
    };
  },
};

// ── 学案讨论 discussion ──────────────────────────────────────────────────────

interface DiscussionRow {
  id: string;
  author_id: string;
  content: string;
  parent_id: string | null;
  created_at: number;
}

function readDiscussionRows(db: BetterSqliteDatabase, run: ActivityRunRow, localId: string): DiscussionRow[] {
  const window = readRunWindow(run);
  try {
    return db
      .prepare(
        `SELECT id, author_id, content, parent_id, created_at
           FROM lesson_discussions
          WHERE activity_id = ? AND created_at >= ? AND created_at <= ?
          ORDER BY created_at ASC
          LIMIT 2000`,
      )
      .all(localId, window.from, window.to) as DiscussionRow[];
  } catch {
    return [];
  }
}

const discussionHandler: ClassroomActivityHandler = {
  type: 'discussion',
  label: { zh: '讨论', en: 'Discussion' },
  runnable: true,
  listAvailable(db, ctx) {
    return listXueanActivities(db, ctx.lessonId, ['discussion']);
  },
  validateStart(db, ctx) {
    return validateXueanStart(db, ctx, 'discussion');
  },
  aggregate(db, run) {
    const localId = localIdOf(run.activity_id, 'xuean:');
    const activity = readXueanActivity(db, localId);
    const config = parseJsonObject(activity?.config_json);
    const rows = readDiscussionRows(db, run, localId);
    const posts = rows.filter((row) => !row.parent_id);
    const replies = rows.filter((row) => row.parent_id);
    const participants = new Set(rows.map((row) => row.author_id).filter(Boolean)).size;
    const curated = readRunPayload(run).curated ?? [];

    const blocks: ActivityBlock[] = [
      { kind: 'count', id: 'posts', title: '主帖', count: posts.length, unit: 'posts' },
      { kind: 'count', id: 'replies', title: '回复', count: replies.length, unit: 'replies' },
    ];

    const words = buildWordCloud(
      rows.map((row) => row.content),
      12,
    );
    if (words.length > 0) {
      blocks.push({ kind: 'words', id: 'words', title: '讨论热词（去标识）', sourceCount: rows.length, items: words });
    }
    blocks.push({
      kind: 'curated',
      id: 'curated',
      title: '教师精选',
      items: curated.slice(0, 6).map((item) => ({ id: item.id, text: item.text, pickedAt: item.pickedAt })),
    });

    const aggregate = baseAggregate(db, run, activity?.title ?? '', 'discussion');
    return {
      ...aggregate,
      prompt: typeof config.prompt === 'string' ? config.prompt : aggregate.prompt,
      participants,
      completed: participants,
      blocks,
    };
  },
  curate(db, run, input) {
    const localId = localIdOf(run.activity_id, 'xuean:');
    const rows = readDiscussionRows(db, run, localId);
    const post = rows.find((row) => row.id === input.postId);
    if (!post) return { ok: false, status: 404, error: 'Post not found in this run window' };
    const text = sanitizeCuratedText(post.content);
    if (!text) return { ok: false, status: 400, error: 'Post content is empty' };
    return { ok: true, item: { id: post.id, text, pickedAt: Date.now() } };
  },
};

// ── 学案填表 form ───────────────────────────────────────────────────────────

const formHandler: ClassroomActivityHandler = {
  type: 'form',
  label: { zh: '填表', en: 'Form' },
  runnable: true,
  listAvailable(db, ctx) {
    return listXueanActivities(db, ctx.lessonId, ['form']);
  },
  validateStart(db, ctx) {
    return validateXueanStart(db, ctx, 'form');
  },
  aggregate(db, run) {
    const localId = localIdOf(run.activity_id, 'xuean:');
    const activity = readXueanActivity(db, localId);
    const fields = parseFormConfig(activity?.config_json);
    const rows = readProgressRows(db, run, localId);
    const answersList = rows.map((row) => readSubmittedAnswers(row.submission_json));
    const aggregate = baseAggregate(db, run, activity?.title ?? '', 'form');

    const blocks: ActivityBlock[] = [];
    for (const field of fields) {
      const title = field.label || field.id;
      const values = answersList
        .map((answers) => (answers ? answers[field.id] : undefined))
        .filter((value) => value !== undefined && value !== null && value !== '');

      if (field.type === 'select') {
        const counts = new Map<string, number>(field.options.map((option) => [option, 0]));
        for (const value of values) {
          const key = String(value);
          if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        blocks.push({
          kind: 'distribution',
          id: field.id,
          title,
          options: field.options.map((label) => {
            const count = counts.get(label) ?? 0;
            return { label, count, share: rows.length > 0 ? Math.round((count / rows.length) * 100) : 0 };
          }),
        });
        continue;
      }

      if (field.type === 'checkbox') {
        const yes = values.filter((value) => value === true || value === 'true').length;
        blocks.push({
          kind: 'distribution',
          id: field.id,
          title,
          options: [
            { label: '是', count: yes, share: rows.length > 0 ? Math.round((yes / rows.length) * 100) : 0 },
            {
              label: '否',
              count: values.length - yes,
              share: rows.length > 0 ? Math.round(((values.length - yes) / rows.length) * 100) : 0,
            },
          ],
        });
        continue;
      }

      // 文本/数字：只出份数；文本额外给去标识词云，不展示个体原值
      blocks.push({ kind: 'count', id: field.id, title, count: values.length, unit: 'answers' });
      if (field.type === 'text' || field.type === 'textarea') {
        const words = buildWordCloud(
          values.map((value) => String(value)),
          8,
        );
        if (words.length > 0) {
          blocks.push({
            kind: 'words',
            id: `${field.id}:words`,
            title: `${title} · 高频词`,
            sourceCount: values.length,
            items: words,
          });
        }
      }
    }

    return {
      ...aggregate,
      participants: rows.length,
      completed: completedCount(rows),
      blocks,
    };
  },
};

// ── 学案通用兜底（插件活动类型） ────────────────────────────────────────────

const genericXueanHandler: ClassroomActivityHandler = {
  type: 'xuean:generic',
  label: { zh: '其他学案活动', en: 'Other lesson activity' },
  runnable: false,
  aggregate(db, run) {
    const localId = localIdOf(run.activity_id, 'xuean:');
    const activity = readXueanActivity(db, localId);
    const rows = readProgressRows(db, run, localId);
    const aggregate = baseAggregate(db, run, activity?.title ?? '', activity?.type ?? 'xuean');
    return {
      ...aggregate,
      participants: rows.length,
      completed: completedCount(rows),
      blocks: [
        {
          kind: 'hint',
          id: 'hint',
          text: '该活动类型暂未提供聚合视图，这里只统计参与人数与完成人数。',
        },
      ],
    };
  },
};

// ── 测评 assessment ─────────────────────────────────────────────────────────

interface AssessmentItemRow {
  id: string;
  stem: string;
  type: string;
}

function scoreBucket(score: number, max: number): string {
  if (!max) return '—';
  const percent = Math.round((score / max) * 100);
  if (percent >= 90) return '90-100';
  if (percent >= 80) return '80-89';
  if (percent >= 70) return '70-79';
  if (percent >= 60) return '60-69';
  return '0-59';
}

const assessmentHandler: ClassroomActivityHandler = {
  type: 'assessment',
  label: { zh: '测评 / 测验', en: 'Assessment' },
  runnable: true,
  listAvailable(db, ctx) {
    try {
      const rows = db
        .prepare(
          `SELECT a.id, a.title, a.kind, asg.id AS assignment_id
             FROM assessments a
             JOIN assessment_assignments asg ON asg.assessment_id = a.id
            WHERE asg.lesson_id = ? AND a.status IN ('published', 'closed')
            GROUP BY a.id
            ORDER BY MAX(asg.created_at) DESC`,
        )
        .all(ctx.lessonId) as { id: string; title: string; kind: string; assignment_id: string }[];
      return rows.map((row) => ({
        activityId: `assessment:${row.id}`,
        activityType: 'assessment',
        title: row.title,
        source: 'assessment' as const,
        meta: { kind: row.kind, assignmentId: row.assignment_id },
      }));
    } catch {
      return [];
    }
  },
  validateStart(db, ctx) {
    const assessmentId = ctx.localId;
    try {
      const assessment = db.prepare('SELECT id, status FROM assessments WHERE id = ?').get(assessmentId) as
        { id: string; status: string } | undefined;
      if (!assessment) return { ok: false, status: 404, error: 'Assessment not found' };
      if (!['published', 'closed'].includes(assessment.status)) {
        return { ok: false, status: 400, error: 'Assessment is not published' };
      }
      const assignmentId = typeof ctx.body.assignmentId === 'string' ? ctx.body.assignmentId : '';
      const assignment = assignmentId
        ? (db
            .prepare('SELECT id FROM assessment_assignments WHERE id = ? AND assessment_id = ? AND lesson_id = ?')
            .get(assignmentId, assessmentId, ctx.lessonId) as { id: string } | undefined)
        : (db
            .prepare(
              'SELECT id FROM assessment_assignments WHERE assessment_id = ? AND lesson_id = ? ORDER BY created_at DESC LIMIT 1',
            )
            .get(assessmentId, ctx.lessonId) as { id: string } | undefined);
      if (!assignment) {
        return { ok: false, status: 400, error: 'No assessment assignment for this lesson' };
      }
      return { ok: true };
    } catch {
      return { ok: false, status: 500, error: 'Assessment lookup failed' };
    }
  },
  aggregate(db, run) {
    const assessmentId = localIdOf(run.activity_id, 'assessment:');
    const window = readRunWindow(run);
    const payload = readRunPayload(run);
    const aggregate = baseAggregate(db, run, payload.activityTitle ?? '', 'assessment');

    let title = payload.activityTitle ?? '';
    let items: AssessmentItemRow[];
    try {
      const row = db.prepare('SELECT title FROM assessments WHERE id = ?').get(assessmentId) as
        { title?: string } | undefined;
      title = row?.title ?? title;
      items = db
        .prepare('SELECT id, stem, type FROM assessment_items WHERE assessment_id = ? ORDER BY sort_order ASC LIMIT 40')
        .all(assessmentId) as AssessmentItemRow[];
    } catch {
      items = [];
    }

    const assignmentId =
      typeof payload.assignmentId === 'string' && payload.assignmentId
        ? payload.assignmentId
        : ((
            db
              .prepare(
                'SELECT id FROM assessment_assignments WHERE assessment_id = ? AND lesson_id = ? ORDER BY created_at DESC LIMIT 1',
              )
              .get(assessmentId, run.lesson_id) as { id?: string } | undefined
          )?.id ?? '');

    let attempts: {
      id: string;
      student_id: string | null;
      status: string;
      score: number | null;
      max: number | null;
    }[] = [];
    if (assignmentId) {
      try {
        attempts = db
          .prepare(
            `SELECT id, student_id, status, score, max_score AS max
               FROM assessment_attempts
              WHERE assignment_id = ?
                AND COALESCE(submitted_at, started_at) >= ?
                AND COALESCE(submitted_at, started_at) <= ?`,
          )
          .all(assignmentId, window.from, window.to) as typeof attempts;
      } catch {
        attempts = [];
      }
    }

    const submitted = attempts.filter((attempt) => ['submitted', 'graded', 'released'].includes(attempt.status));
    const participants = new Set(attempts.map((attempt) => attempt.student_id).filter(Boolean)).size;
    const blocks: ActivityBlock[] = [];

    const scored = submitted.filter((attempt) => typeof attempt.score === 'number' && Number(attempt.max) > 0);
    if (scored.length > 0) {
      const buckets = ['0-59', '60-69', '70-79', '80-89', '90-100'];
      const counts = new Map<string, number>(buckets.map((bucket) => [bucket, 0]));
      let sum = 0;
      for (const attempt of scored) {
        const score = Number(attempt.score);
        const max = Number(attempt.max);
        sum += (score / max) * 100;
        const bucket = scoreBucket(score, max);
        counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
      }
      blocks.push({
        kind: 'score',
        id: 'score',
        title: '得分分布（百分制）',
        average: Math.round(sum / scored.length),
        max: Math.max(...scored.map((attempt) => Math.round((Number(attempt.score) / Number(attempt.max)) * 100))),
        buckets: buckets.map((label) => ({ label, count: counts.get(label) ?? 0 })),
      });
    }

    if (submitted.length > 0 && items.length > 0) {
      try {
        const placeholders = submitted.map(() => '?').join(',');
        const rows = db
          .prepare(
            `SELECT item_id, SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct,
                    SUM(CASE WHEN is_correct IS NOT NULL THEN 1 ELSE 0 END) AS answered
               FROM assessment_answers
              WHERE attempt_id IN (${placeholders})
              GROUP BY item_id`,
          )
          .all(...submitted.map((attempt) => attempt.id)) as {
          item_id: string;
          correct: number;
          answered: number;
        }[];
        const byItem = new Map(rows.map((row) => [row.item_id, row]));
        for (const item of items.slice(0, 8)) {
          const row = byItem.get(item.id);
          if (!row || Number(row.answered) === 0) continue;
          const answered = Number(row.answered);
          const correct = Number(row.correct);
          blocks.push({
            kind: 'accuracy',
            id: item.id,
            title: item.stem || item.id,
            correct,
            answered,
            rate: answered > 0 ? Math.round((correct / answered) * 100) : null,
          });
        }
      } catch {
        // 题目正确率是增强信息，读失败不影响整体聚合
      }
    }

    if (blocks.length === 0) {
      blocks.push({
        kind: 'hint',
        id: 'empty',
        text: attempts.length === 0 ? '本次运行还没有学生开始作答。' : '已收到作答，等待提交后生成统计。',
      });
    }

    return {
      ...aggregate,
      activityTitle: title,
      participants,
      completed: submitted.length,
      blocks,
    };
  },
};

// ── 学案活动清单/校验的公共实现 ─────────────────────────────────────────────

function listXueanActivities(db: BetterSqliteDatabase, lessonId: string, types: string[]): ClassroomActivityOption[] {
  if (types.length === 0) return [];
  try {
    const placeholders = types.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id, type, title FROM lesson_activities
          WHERE lesson_id = ? AND visible = 1 AND type IN (${placeholders})
          ORDER BY order_index ASC`,
      )
      .all(lessonId, ...types) as { id: string; type: string; title: string }[];
    return rows.map((row) => ({
      activityId: `xuean:${row.id}`,
      activityType: row.type,
      title: row.title,
      source: 'xuean' as const,
    }));
  } catch {
    return [];
  }
}

function validateXueanStart(
  db: BetterSqliteDatabase,
  ctx: HandlerStartContext,
  expectedType: string,
): { ok: true } | { ok: false; status: number; error: string } {
  const activity = readXueanActivity(db, ctx.localId);
  if (!activity) return { ok: false, status: 404, error: 'Activity not found' };
  if (activity.lesson_id !== ctx.lessonId) {
    return { ok: false, status: 404, error: 'Activity not found in this lesson' };
  }
  if (activity.type !== expectedType) {
    return { ok: false, status: 400, error: `Activity type "${activity.type}" cannot be launched as ${expectedType}` };
  }
  if (Number(activity.visible) !== 1) return { ok: false, status: 400, error: 'Activity is not published' };
  return { ok: true };
}

// ── 白板随堂测（实时聚合，不依赖 activity_runs） ────────────────────────────

export interface LessonQuizLiveView {
  activityId: string;
  activityTitle: string;
  elementId: string;
  participants: number;
  answered: number;
  correct: number;
  rate: number | null;
  startedAt: number | null;
  blocks: ActivityBlock[];
}

/**
 * 最近一次随堂测的实时正确率。
 *
 * 白板随堂测由白板元素发起、没有运行实例表行；这里按「最近 N 分钟内仍有提交的
 * 元素」聚合，只出正确率与答题人数，不返回个体答案。
 */
export function buildLessonQuizLiveView(
  db: BetterSqliteDatabase,
  lessonId: string,
  windowMinutes = 120,
): LessonQuizLiveView | null {
  const since = Date.now() - windowMinutes * 60_000;
  try {
    const latest = db
      .prepare(
        `SELECT element_id, MAX(submitted_at) AS last_at, MIN(submitted_at) AS first_at
           FROM lesson_quiz_submissions
          WHERE lesson_id = ? AND submitted_at >= ?
          GROUP BY element_id
          ORDER BY last_at DESC
          LIMIT 1`,
      )
      .get(lessonId, since) as { element_id: string; last_at: number; first_at: number } | undefined;
    if (!latest) return null;

    const stats = db
      .prepare(
        `SELECT COUNT(*) AS answered,
                COUNT(DISTINCT student_id) AS participants,
                SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct
           FROM lesson_quiz_submissions
          WHERE lesson_id = ? AND element_id = ? AND submitted_at >= ?`,
      )
      .get(lessonId, latest.element_id, since) as
      { answered?: number; participants?: number; correct?: number } | undefined;
    const answered = Number(stats?.answered) || 0;
    const correct = Number(stats?.correct) || 0;
    const rate = answered > 0 ? Math.round((correct / answered) * 100) : null;

    const blocks: ActivityBlock[] = [
      {
        kind: 'accuracy',
        id: 'accuracy',
        title: '全班正确率',
        correct,
        answered,
        rate,
      },
    ];

    return {
      activityId: `lesson-quiz:${latest.element_id}`,
      activityTitle: '白板随堂测',
      elementId: latest.element_id,
      participants: Number(stats?.participants) || 0,
      answered,
      correct,
      rate,
      startedAt: Number(latest.first_at) || null,
      blocks,
    };
  } catch {
    return null;
  }
}

// ── 注册内置处理器 ─────────────────────────────────────────────────────────

registerClassroomActivityHandler(surveyHandler);
registerClassroomActivityHandler(discussionHandler);
registerClassroomActivityHandler(formHandler);
registerClassroomActivityHandler(genericXueanHandler);
registerClassroomActivityHandler(assessmentHandler);
