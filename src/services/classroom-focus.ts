/**
 * 课堂专注度 · 学生端焦点离开事件的前端 API（Issue IL7FHS）。
 *
 * 与后端 `server/services/classroom-focus-service.ts` 的返回结构一一对应。
 * 三个消费面：
 *  1. 学生端采集 hook（`useLessonFocusTracking`）——只关心 `enabled` 与告知文案；
 *  2. 教师端课中聚合面板（`FocusAwayPanel`）——`FocusLessonSummary`；
 *  3. 课后报告卡（`FocusAwayReportCard`）与学期页——`FocusLessonSummary` / `FocusSemesterSummary`。
 */

export type ClassroomFocusEventType = 'blur' | 'visibilitychange' | 'pagehide';
export type ClassroomFocusEventAction = ClassroomFocusEventType | 'return';

export interface ClassroomFocusTrackingState {
  lessonId: string;
  sessionId: string | null;
  stage: string | null;
  /** true = 本节处于授课中，可以采集。 */
  enabled: boolean;
  collectionStage: string;
  eventTypes: ClassroomFocusEventType[];
  privacyNotice: { zh: string; en: string };
  retentionNote: { zh: string; en: string };
}

export interface ClassroomFocusStudentSummary {
  studentId: string;
  studentName: string | null;
  eventCount: number;
  awayMs: number;
  longestAwayMs: number;
  lastLeftAt: number;
  lastReturnedAt: number | null;
  pendingReturn: boolean;
}

export interface ClassroomFocusLessonSummary {
  lessonId: string;
  sessionId: string | null;
  classId: string | null;
  stage: string | null;
  collectionEnabled: boolean;
  totals: {
    eventCount: number;
    studentCount: number;
    awayMs: number;
    pendingReturnCount: number;
    byType: Record<ClassroomFocusEventType, number>;
  };
  students: ClassroomFocusStudentSummary[];
  updatedAt: number;
}

export type ClassroomFocusSemesterGroupBy = 'student' | 'class' | 'lesson';

export interface ClassroomFocusSemesterGroup {
  key: string;
  groupBy: ClassroomFocusSemesterGroupBy;
  studentId: string | null;
  studentName: string | null;
  classId: string | null;
  className: string | null;
  lessonId: string | null;
  lessonTitle: string | null;
  sessionCount: number;
  eventCount: number;
  studentCount: number;
  awayMs: number;
  longestAwayMs: number;
  pendingReturnCount: number;
  lastOccurredAt: number | null;
}

export interface ClassroomFocusSemesterSummary {
  groupBy: ClassroomFocusSemesterGroupBy;
  filters: {
    academicYear: string | null;
    classId: string | null;
    studentId: string | null;
    lessonId: string | null;
    from: number | null;
    to: number | null;
  };
  totals: {
    sessionCount: number;
    eventCount: number;
    studentCount: number;
    awayMs: number;
    pendingReturnCount: number;
  };
  groups: ClassroomFocusSemesterGroup[];
}

export interface ClassroomFocusSemesterQuery {
  academicYear?: string | null;
  classId?: string | null;
  studentId?: string | null;
  lessonId?: string | null;
  from?: number | null;
  to?: number | null;
  groupBy?: ClassroomFocusSemesterGroupBy;
  limit?: number;
}

type Result<T> = { ok: true; data: T } | { ok: false; error: unknown };

const lessonUrl = (lessonId: string, suffix: string) =>
  `/api/classroom/sessions/${encodeURIComponent(lessonId)}/${suffix}`;

/** 采集开关 + 隐私告知。 */
export async function fetchFocusTracking(lessonId: string): Promise<Result<ClassroomFocusTrackingState>> {
  const res = await fetch(lessonUrl(lessonId, 'focus-tracking'));
  if (!res.ok) return { ok: false, error: await res.json().catch(() => ({})) };
  return { ok: true, data: (await res.json()) as ClassroomFocusTrackingState };
}

/**
 * 上报一次离开 / 返回。
 *
 * `keepalive` 让 `pagehide`（关标签页 / 切前台应用）时的上报也能发出去；
 * 服务端对非授课阶段与重复事件返回 `accepted:false`，这里不当作失败。
 */
export async function reportFocusEvent(
  lessonId: string,
  eventType: ClassroomFocusEventAction,
  options: { occurredAt?: number; studentName?: string | null; keepalive?: boolean } = {},
): Promise<void> {
  const body = JSON.stringify({
    eventType,
    occurredAt: options.occurredAt ?? Date.now(),
    studentName: options.studentName ?? null,
  });
  try {
    await fetch(lessonUrl(lessonId, 'focus-events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: options.keepalive === true,
    });
  } catch {
    // 离开 / 关闭页面时网络失败是常态；不重试、不打扰学生。
  }
}

/** 课节聚合快照（教师端实时面板 + 课后报告卡）。 */
export async function fetchFocusSummary(
  lessonId: string,
  sessionId?: string | null,
): Promise<Result<ClassroomFocusLessonSummary>> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
  const res = await fetch(`${lessonUrl(lessonId, 'focus-summary')}${query}`);
  if (!res.ok) return { ok: false, error: await res.json().catch(() => ({})) };
  return { ok: true, data: (await res.json()) as ClassroomFocusLessonSummary };
}

/** 学期整体记录（按学生 / 班级 / 课节汇总）。 */
export async function fetchSemesterFocusSummary(
  query: ClassroomFocusSemesterQuery = {},
): Promise<Result<ClassroomFocusSemesterSummary>> {
  const params = new URLSearchParams();
  if (query.academicYear) params.set('academicYear', query.academicYear);
  if (query.classId) params.set('classId', query.classId);
  if (query.studentId) params.set('studentId', query.studentId);
  if (query.lessonId) params.set('lessonId', query.lessonId);
  if (typeof query.from === 'number') params.set('from', String(query.from));
  if (typeof query.to === 'number') params.set('to', String(query.to));
  if (query.groupBy) params.set('groupBy', query.groupBy);
  if (typeof query.limit === 'number') params.set('limit', String(query.limit));

  const suffix = params.toString();
  const res = await fetch(`/api/classroom/focus-events/semester${suffix ? `?${suffix}` : ''}`);
  if (!res.ok) return { ok: false, error: await res.json().catch(() => ({})) };
  return { ok: true, data: (await res.json()) as ClassroomFocusSemesterSummary };
}

/** 毫秒 → 「2分30秒」/「2m 30s」；用于离开时长展示（不做四舍五入到分钟以免抹掉秒级信息）。 */
export function formatAwayDuration(ms: number, lang: 'zh' | 'en'): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (lang === 'zh') {
    if (hours > 0) return `${hours}小时${restMinutes}分`;
    if (minutes > 0) return `${minutes}分${seconds}秒`;
    return `${seconds}秒`;
  }
  if (hours > 0) return `${hours}h ${restMinutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}
