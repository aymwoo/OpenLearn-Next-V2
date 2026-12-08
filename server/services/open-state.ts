/**
 * 课节级「环节 / 活动开放状态」契约（Issue IL160Z）。
 *
 * 状态存在 `classroom_sessions.settings_json.viewState.openState`，与备课期的
 * `timeline[].gates` / `lesson_activities.visible` 静态配置分离。单独成文件让
 * SegmentGateService、ClassroomSessionService 与路由共享同一份类型与读写逻辑，
 * 又不引入 services 之间的循环 import（presence → segment-gate-service）。
 */
import { kernelContainer } from '../../packages/core/kernel/index.js';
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
