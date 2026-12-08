/**
 * 课节级「环节 / 活动开放状态」前端 API（Issue IL160Z）。
 * 服务端为唯一真值：教师端写入后以响应回写本地，不本地乐观切换。
 */
export type OpenStateValue = 'follow' | 'open' | 'closed';
export type OpenStateKind = 'segment' | 'activity';

export interface LessonOpenState {
  segments: Record<string, OpenStateValue>;
  activities: Record<string, OpenStateValue>;
}

export const EMPTY_OPEN_STATE: LessonOpenState = { segments: {}, activities: {} };

export interface OpenStateEntry {
  kind: OpenStateKind;
  id: string;
  state: OpenStateValue;
}

type Result<T> = { ok: true; data: T } | { ok: false; error: unknown };

const sessionUrl = (lessonId: string) => `/api/classroom/sessions/${encodeURIComponent(lessonId)}/open-state`;

export async function getOpenState(lessonId: string): Promise<Result<LessonOpenState>> {
  const res = await fetch(sessionUrl(lessonId));
  if (!res.ok) return { ok: false, error: await res.json().catch(() => ({})) };
  const body = await res.json();
  return { ok: true, data: (body?.openState as LessonOpenState) ?? EMPTY_OPEN_STATE };
}

export async function setOpenState(
  lessonId: string,
  entry: OpenStateEntry,
): Promise<Result<{ openState: LessonOpenState }>> {
  const res = await fetch(sessionUrl(lessonId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  });
  if (!res.ok) return { ok: false, error: await res.json().catch(() => ({})) };
  return { ok: true, data: await res.json() };
}

export async function bulkOpenState(
  lessonId: string,
  entries: OpenStateEntry[],
): Promise<Result<{ openState: LessonOpenState }>> {
  const res = await fetch(`${sessionUrl(lessonId)}/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries }),
  });
  if (!res.ok) return { ok: false, error: await res.json().catch(() => ({})) };
  return { ok: true, data: await res.json() };
}

/** 恢复跟随：清空所有显式状态，全部回到默认 follow。 */
export async function resetOpenState(lessonId: string): Promise<Result<{ openState: LessonOpenState }>> {
  const res = await fetch(`${sessionUrl(lessonId)}/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!res.ok) return { ok: false, error: await res.json().catch(() => ({})) };
  return { ok: true, data: await res.json() };
}

export function stateOf(state: LessonOpenState, kind: OpenStateKind, id: string): OpenStateValue {
  return (kind === 'segment' ? state.segments[id] : state.activities[id]) ?? 'follow';
}

export function countOpenStates(
  state: LessonOpenState,
  kind: OpenStateKind,
  ids: string[],
): { follow: number; open: number; closed: number } {
  const counts = { follow: 0, open: 0, closed: 0 };
  for (const id of ids) counts[stateOf(state, kind, id)] += 1;
  return counts;
}
