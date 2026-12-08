/**
 * 课节级「环节 / 活动开放状态」契约（Issue IL160Z）。
 *
 * 状态存在 `classroom_sessions.settings_json.viewState.openState`，与备课期的
 * `timeline[].gates` / `lesson_activities.visible` 静态配置分离。单独成文件让
 * SegmentGateService、ClassroomSessionService 与路由共享同一份类型与读写逻辑，
 * 又不引入 services 之间的循环 import（presence → segment-gate-service）。
 */
import type Database from 'better-sqlite3';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { xueanSegmentTypeForActivity } from '../../packages/core/plugin-host/course-delivery-mode.js';
import { ARCHIVED_REPORT_STAGE } from './classroom-runtime-service.js';

export type OpenStateValue = 'follow' | 'open' | 'closed';
export type OpenStateKind = 'segment' | 'activity';

export interface LessonOpenState {
  segments: Record<string, OpenStateValue>;
  activities: Record<string, OpenStateValue>;
}

export const EMPTY_OPEN_STATE: LessonOpenState = { segments: {}, activities: {} };

const VALID_VALUES = new Set<string>(['follow', 'open', 'closed']);

function parseBucket(raw: unknown): Record<string, OpenStateValue> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const bucket: Record<string, OpenStateValue> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (id && typeof value === 'string' && VALID_VALUES.has(value)) {
      bucket[id] = value as OpenStateValue;
    }
  }
  return bucket;
}

export function parseOpenState(raw: unknown): LessonOpenState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_OPEN_STATE;
  const state = raw as { segments?: unknown; activities?: unknown };
  return { segments: parseBucket(state.segments), activities: parseBucket(state.activities) };
}

/** 读取当前非归档会话的 openState；无会话 / 无配置即空状态（全部 follow）。 */
export function readOpenState(lessonId: string): LessonOpenState {
  const row = kernelContainer.db
    .prepare(
      `SELECT settings_json AS settings FROM classroom_sessions
       WHERE lesson_id = ? AND stage != ? ORDER BY created_at DESC LIMIT 1`,
    )
    .get(lessonId, ARCHIVED_REPORT_STAGE) as { settings: string | null } | undefined;
  if (!row?.settings) return EMPTY_OPEN_STATE;
  try {
    const parsed = JSON.parse(row.settings) as { viewState?: { openState?: unknown } };
    return parseOpenState(parsed.viewState?.openState);
  } catch {
    return EMPTY_OPEN_STATE;
  }
}

export function bucketOf(state: LessonOpenState, kind: OpenStateKind): Record<string, OpenStateValue> {
  return kind === 'segment' ? state.segments : state.activities;
}

/** 未配置一律 follow：新建环节 / 活动自动继承默认，无需写入。 */
export function stateOf(state: LessonOpenState, kind: OpenStateKind, id: string): OpenStateValue {
  return bucketOf(state, kind)[id] ?? 'follow';
}

export function mergeOpenState(
  base: LessonOpenState,
  kind: OpenStateKind,
  id: string,
  value: OpenStateValue,
): LessonOpenState {
  const bucket = { ...bucketOf(base, kind), [id]: value };
  return kind === 'segment' ? { ...base, segments: bucket } : { ...base, activities: bucket };
}

/**
 * 活动最终进入状态（Issue IL19AR）。
 *
 * 活动级显式「允许进入 / 暂停进入」无条件覆盖环节级设置；「跟随课堂」继承所属环节。
 * 这条规则对所有教学环节类型一视同仁，不能对个别环节硬编码。
 */
export function effectiveOpenState(
  state: LessonOpenState,
  segmentId: string | null | undefined,
  activityId: string,
): OpenStateValue {
  const activityState = stateOf(state, 'activity', activityId);
  if (activityState !== 'follow') return activityState;
  return segmentId ? stateOf(state, 'segment', segmentId) : 'follow';
}

interface TimelineSegmentRef {
  id: string;
  type?: string | null;
}

/** 内置活动类型 → 学案环节语义，与前端 groupXueanActivities 同口径。 */
const ACTIVITY_SEGMENT_KIND: Record<string, 'preview' | 'study' | 'drill'> = {
  reading: 'preview',
  courseware: 'preview',
  discussion: 'study',
  survey: 'study',
  quiz: 'drill',
  submission: 'drill',
  form: 'drill',
  scratch: 'drill',
};

function inferActivitySegmentId(type: string, segments: TimelineSegmentRef[]): string | null {
  const kind = ACTIVITY_SEGMENT_KIND[type];
  if (!kind) return null;
  const target = xueanSegmentTypeForActivity(kind);
  const matches = (segment: TimelineSegmentRef): boolean => {
    const actual = typeof segment.type === 'string' ? segment.type.trim() : '';
    return actual === target || (target === 'xuean' && actual === 'xuean:study');
  };
  const matched = segments.find(matches);
  if (matched) return matched.id;
  // 只有通用研读环节时，所有已知学案活动都归到它，避免存量课节空白。
  return segments.find((segment) => segment.type === 'xuean' || segment.type === 'xuean:study')?.id ?? null;
}

/**
 * 解析课节内每个活动的归属环节 id，供 effectiveOpenState 使用。
 *
 * 归属优先级与教师端大纲分组一致：显式 segment_id → config_json.segmentId → 按 type 推断；
 * 都不命中为 null（未归属的活动只按自身状态判定）。
 */
export function resolveActivitySegmentRefs(
  db: Database.Database,
  lessonId: string,
  at: number = Date.now(),
): Map<string, string | null> {
  const lesson = db.prepare('SELECT timeline FROM lessons WHERE id = ?').get(lessonId) as
    { timeline?: string | null } | undefined;
  let segments: TimelineSegmentRef[] = [];
  if (lesson?.timeline) {
    try {
      const parsed: unknown = typeof lesson.timeline === 'string' ? JSON.parse(lesson.timeline) : lesson.timeline;
      if (Array.isArray(parsed)) {
        segments = parsed.filter(
          (item): item is TimelineSegmentRef =>
            !!item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string',
        );
      }
    } catch {
      // timeline 损坏按无环节处理，活动退化为未归属。
    }
  }

  const rows = db
    .prepare(
      `SELECT id, segment_id, type, config_json FROM lesson_activities
       WHERE lesson_id = ? AND visible = 1 AND (release_at IS NULL OR release_at <= ?)`,
    )
    .all(lessonId, at) as Array<{ id: string; segment_id: string | null; type: string; config_json: string | null }>;
  const refs = new Map<string, string | null>();
  for (const row of rows) {
    const explicit = typeof row.segment_id === 'string' ? row.segment_id.trim() : '';
    if (explicit && segments.some((segment) => segment.id === explicit)) {
      refs.set(row.id, explicit);
      continue;
    }
    let fromConfig = '';
    if (row.config_json) {
      try {
        const parsed = JSON.parse(row.config_json) as { segmentId?: unknown };
        if (typeof parsed?.segmentId === 'string') fromConfig = parsed.segmentId.trim();
      } catch {
        // 配置损坏时继续按 type 推断
      }
    }
    if (fromConfig && segments.some((segment) => segment.id === fromConfig)) {
      refs.set(row.id, fromConfig);
      continue;
    }
    refs.set(row.id, inferActivitySegmentId(row.type, segments));
  }
  return refs;
}
