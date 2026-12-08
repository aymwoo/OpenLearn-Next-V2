/**
 * 交互课件 postMessage 归一化（IL1EYK）。
 *
 * 为什么需要它：平台自研出题器导出的 HTML 课件上报的是
 * `postMessage(JSON.stringify({ name, value }), '*')` —— 一段字符串、且没有 `type`
 * 字段。宿主既有两处监听器都在 `typeof data !== 'object'` 时直接 return，
 * 于是这类课件的成绩被静默丢弃（课件里显示 8/8，平台零事件）。
 *
 * 设计约束：
 * - 解析只针对「看起来像 JSON 对象」的字符串，且受 `maxParseLength` 上限约束；
 *   不能对任意跨窗口消息做 JSON.parse，避免 Vite HMR / 第三方插件的通信造成
 *   CPU 与 GC 抖动（见 lms-bridge.ts 中同款注释）。
 * - 归一化只负责「判定 + 取字段」，不写库、不发请求。
 * - 判不出来的一律返回 kind='unknown' 并带 reason，供调用方落诊断分桶，
 *   不允许静默丢弃。
 */

/** 归一化后的事件种类。 */
export type CoursewareMessageKind = 'submit' | 'progress' | 'finish' | 'unknown';

/** 消息来源形态，用于诊断「这类课件走的是哪条路」。 */
export type CoursewareMessageOrigin = 'envelope' | 'legacy-string' | 'legacy-object' | 'unknown';

/** 判为 unknown 的具体原因。 */
export type CoursewareMessageUnknownReason =
  'non-object' | 'invalid-json' | 'too-large' | 'unsupported-type' | 'missing-score' | 'invalid-score';

export interface NormalizedCoursewareMessage {
  kind: CoursewareMessageKind;
  origin: CoursewareMessageOrigin;
  /** 协议类型（信封里的 type；legacy 归一化时固定为 legacy:name-value） */
  protocol: string;
  payload: Record<string, unknown>;
  /** 解析前的原始数据，便于调试面板回看 */
  raw: unknown;
  score?: number;
  total?: number;
  completion?: number;
  attemptId?: string;
  /** legacy { name, value } 里的 name，仅用于诊断（不要拿它当成绩归属） */
  title?: string;
  reason?: CoursewareMessageUnknownReason;
}

/** 默认解析上限：64KB。超过这个体积的字符串不解析，直接判为 too-large。 */
export const DEFAULT_MAX_PARSE_LENGTH = 64 * 1024;

/** 只认这三种信封类型之外的 score 别名。 */
const SUBMIT_TYPES = new Set(['LMS_SUBMIT', 'courseware:score', 'openlearn-cw-sdk:score']);

function pickNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function unknownOf(
  raw: unknown,
  reason: CoursewareMessageUnknownReason,
  protocol = '',
  payload: Record<string, unknown> = {},
): NormalizedCoursewareMessage {
  return { kind: 'unknown', origin: 'unknown', protocol, payload, raw, reason };
}

/**
 * 把一条 iframe `postMessage` 的 `event.data` 归一化为统一结构。
 *
 * @param data 原始 `event.data`
 * @param options.maxParseLength 字符串解析上限，默认 64KB
 */
export function normalizeCoursewareMessage(
  data: unknown,
  options?: { maxParseLength?: number },
): NormalizedCoursewareMessage {
  const maxParseLength = options?.maxParseLength ?? DEFAULT_MAX_PARSE_LENGTH;

  let candidate: unknown = data;
  let legacyOrigin: CoursewareMessageOrigin | null = null;

  if (typeof data === 'string') {
    if (data.length > maxParseLength) return unknownOf(data, 'too-large');
    const trimmed = data.trim();
    // 只有对象字面量才值得 parse：数组、裸数字、裸字符串都不是成绩上报
    if (!trimmed.startsWith('{')) return unknownOf(data, 'invalid-json');
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return unknownOf(data, 'invalid-json');
    }
    // 字符串里包对象时，只有在没有可识别信封的情况下才算 legacy
    legacyOrigin = 'legacy-string';
  }

  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return unknownOf(data, 'non-object');
  }

  const record = candidate as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';

  if (type) {
    const payload =
      record.payload && typeof record.payload === 'object' && !Array.isArray(record.payload)
        ? (record.payload as Record<string, unknown>)
        : record;
    const attemptId = typeof record.attempt_id === 'string' ? record.attempt_id : undefined;
    const base = { origin: 'envelope' as const, protocol: type, payload, raw: data, attemptId };

    if (SUBMIT_TYPES.has(type)) {
      return {
        ...base,
        kind: 'submit',
        score: pickNumber(payload.score ?? payload.grade),
        total: pickNumber(payload.total ?? payload.fullScore),
        completion: pickNumber(payload.completion ?? payload.progress),
      };
    }
    if (type === 'LMS_SAVE_PROGRESS') {
      return {
        ...base,
        kind: 'progress',
        score: pickNumber(payload.score),
        completion: pickNumber(payload.completion ?? payload.progress),
      };
    }
    if (type === 'LMS_FINISH') {
      return {
        ...base,
        kind: 'finish',
        completion: pickNumber(payload.completion ?? payload.progress),
      };
    }
    // 未知信封：保留 type 供诊断，不要静默吞掉
    return unknownOf(data, 'unsupported-type', type, payload);
  }

  // ── legacy { name, value } ───────────────────────────────────
  const hasValue = Object.prototype.hasOwnProperty.call(record, 'value');
  const hasName = Object.prototype.hasOwnProperty.call(record, 'name');
  if (!hasValue) {
    return hasName ? unknownOf(data, 'missing-score') : unknownOf(data, 'unsupported-type');
  }

  const score = pickNumber(record.value);
  if (score === undefined) return unknownOf(data, 'invalid-score');

  const title = typeof record.name === 'string' ? record.name : undefined;
  const payload: Record<string, unknown> = { score };
  if (title !== undefined) payload.title = title;

  return {
    kind: 'submit',
    origin: legacyOrigin ?? 'legacy-object',
    protocol: 'legacy:name-value',
    payload,
    raw: data,
    score,
    title,
  };
}
