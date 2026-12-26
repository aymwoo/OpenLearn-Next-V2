/**
 * 管理员运行时策略与产品功能开关。
 * 设置是唯一来源：未配置（NULL）时使用历史默认，不再读取环境变量。
 * 列缺失时按未配置处理，避免旧库在迁移完成前改变默认行为。
 */
import { ANSWER_SOURCE_TYPES, type AnswerSourceType } from '../../packages/core/answer-contract/index.js';

export type HttpAccessLogMode = 'off' | 'errors' | 'all';
export const DEFAULT_HTTP_SLOW_MS = 1000;

export type PolicyConfigSource = 'database' | 'default';

export interface RuntimePolicyDbLike {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
  };
}

export interface StoredRuntimePolicyRow {
  bridge_hook_telemetry?: number | boolean | null;
  http_access_log_mode?: string | null;
  http_access_log_ignore?: string | null;
  http_slow_ms?: number | null;
  allow_unsigned_plugins?: number | boolean | null;
  mode_packs_enabled?: number | boolean | null;
  mode_pack_show_xuean_tab?: number | boolean | null;
  answer_channel_json?: string | null;
}

export interface HookTelemetryPolicy {
  enabled: boolean;
  storedValue: boolean | null;
  configSource: PolicyConfigSource;
}

export interface HttpAccessLogPolicy {
  mode: HttpAccessLogMode;
  storedMode: HttpAccessLogMode | null;
  ignorePrefixes: string[];
  storedIgnore: string | null;
  slowMs: number;
  storedSlowMs: number | null;
  modeSource: PolicyConfigSource;
  ignoreSource: PolicyConfigSource;
  slowSource: PolicyConfigSource;
}

export interface AllowUnsignedPolicy {
  /** true = 未签名本地包可默认放行（仍记审计，不是全信任/内联）。false = 必须逐次 x-allow-unsigned: true。 */
  allowByDefault: boolean;
  storedValue: boolean | null;
  configSource: PolicyConfigSource;
}

export interface ModePackPolicy {
  /** 历史默认关闭。 */
  enabled: boolean;
  storedValue: boolean | null;
  configSource: PolicyConfigSource;
  /** Mode Pack 开启时是否显示学生平行学案页。历史默认关闭（隐藏）。 */
  showXueanTab: boolean;
  storedShowXueanTab: boolean | null;
  showXueanTabSource: PolicyConfigSource;
}

/** 答题通道总体模式。阶段 2 只使用 `off` / `shadow`。 */
export type AnswerChannelMode = 'off' | 'shadow' | 'dual' | 'on';
export type AnswerChannelReadMode = 'legacy' | 'unified';
export type AnswerChannelEventsMode = 'legacy' | 'dual' | 'unified';
/** `shadow` = 旧表为事实源、新表影子双写；`answer` 预留给阶段 3 切主。 */
export type AnswerChannelSourceWrite = 'legacy' | 'shadow' | 'answer';
export type AnswerChannelSourceRead = 'legacy' | 'projection';

export interface AnswerChannelSourcePolicy {
  write: AnswerChannelSourceWrite;
  read: AnswerChannelSourceRead;
  /** 0–1，1 = 全量镜像；仅 `write=shadow` 时生效。 */
  sampleRate: number;
}

export interface AnswerChannelPolicy {
  mode: AnswerChannelMode;
  read: AnswerChannelReadMode;
  events: AnswerChannelEventsMode;
  plugins: boolean;
  sources: Record<AnswerSourceType, AnswerChannelSourcePolicy>;
}

export interface ResolvedAnswerChannelPolicy extends AnswerChannelPolicy {
  storedValue: AnswerChannelPolicy | null;
  configSource: PolicyConfigSource;
}

/** 投影型来源默认 `read=projection`（阶段 4 起参与统一读面，旧表仍是事实源）。 */
const ANSWER_PROJECTION_SOURCES: ReadonlySet<AnswerSourceType> = new Set([
  'buzzer',
  'assessment',
  'xuean_activity',
  'courseware',
  'surface_assignment',
]);

function defaultAnswerChannelSourcePolicy(source: AnswerSourceType): AnswerChannelSourcePolicy {
  return {
    write: 'legacy',
    read: ANSWER_PROJECTION_SOURCES.has(source) ? 'projection' : 'legacy',
    sampleRate: 1,
  };
}

/** 默认全关：不双写、不切读、不发新事件、不开放插件。 */
export const DEFAULT_ANSWER_CHANNEL_POLICY: AnswerChannelPolicy = {
  mode: 'off',
  read: 'legacy',
  events: 'legacy',
  plugins: false,
  sources: Object.fromEntries(
    ANSWER_SOURCE_TYPES.map((source) => [source, defaultAnswerChannelSourcePolicy(source)]),
  ) as Record<AnswerSourceType, AnswerChannelSourcePolicy>,
};

export interface RuntimePoliciesSnapshot {
  hookTelemetry: HookTelemetryPolicy;
  httpAccessLog: HttpAccessLogPolicy;
  allowUnsigned: AllowUnsignedPolicy;
  modePacks: ModePackPolicy;
  answerChannel: ResolvedAnswerChannelPolicy;
}

const GLOBAL_ID = 'global';

function parseStoredBool(raw: number | boolean | null | undefined): boolean | null {
  if (raw === 1 || raw === true) return true;
  if (raw === 0 || raw === false) return false;
  return null;
}

function parseStoredMode(raw: string | null | undefined): HttpAccessLogMode | null {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'off' || normalized === 'errors' || normalized === 'all') return normalized;
  return null;
}

export function parseHttpAccessLogIgnoreInput(raw: string | null | undefined): string[] {
  if (raw == null) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function normalizeHttpAccessLogIgnoreInput(raw: string): string {
  const prefixes = parseHttpAccessLogIgnoreInput(raw);
  for (const prefix of prefixes) {
    if (!prefix.startsWith('/') || prefix.includes('://') || prefix.includes('?') || prefix.includes('#')) {
      throw new RuntimePolicyError('HTTP 访问日志忽略前缀必须以 / 开头，且不能包含协议、查询串或片段');
    }
    if (prefix.length > 256) {
      throw new RuntimePolicyError('HTTP 访问日志忽略前缀过长');
    }
  }
  if (prefixes.length > 32) {
    throw new RuntimePolicyError('HTTP 访问日志忽略前缀最多 32 条');
  }
  return prefixes.join(',');
}

export function normalizeHttpSlowMs(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isInteger(value) || value < 50 || value > 60_000) {
    throw new RuntimePolicyError('慢请求阈值必须是 50–60000 之间的整数（毫秒）');
  }
  return value;
}

export class RuntimePolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimePolicyError';
  }
}

export function getStoredRuntimePolicyRow(db: RuntimePolicyDbLike): StoredRuntimePolicyRow | null {
  try {
    const row = db
      .prepare(
        `SELECT bridge_hook_telemetry, http_access_log_mode, http_access_log_ignore, http_slow_ms,
                allow_unsigned_plugins, mode_packs_enabled, mode_pack_show_xuean_tab, answer_channel_json
         FROM site_settings WHERE id = ?`,
      )
      .get(GLOBAL_ID) as StoredRuntimePolicyRow | undefined;
    return row ?? null;
  } catch {
    return null;
  }
}

function boolPolicy(
  storedValue: boolean | null,
  fallback: boolean,
): { enabled: boolean; configSource: PolicyConfigSource } {
  if (storedValue === true || storedValue === false) {
    return { enabled: storedValue, configSource: 'database' };
  }
  return { enabled: fallback, configSource: 'default' };
}

export function resolveHookTelemetryPolicy(db: RuntimePolicyDbLike | null): HookTelemetryPolicy {
  const storedValue = db ? parseStoredBool(getStoredRuntimePolicyRow(db)?.bridge_hook_telemetry) : null;
  const resolved = boolPolicy(storedValue, true);
  return { enabled: resolved.enabled, storedValue, configSource: resolved.configSource };
}

export function resolveHttpAccessLogPolicy(db: RuntimePolicyDbLike | null): HttpAccessLogPolicy {
  const row = db ? getStoredRuntimePolicyRow(db) : null;
  const storedMode = parseStoredMode(row?.http_access_log_mode);
  const storedIgnore = typeof row?.http_access_log_ignore === 'string' ? row.http_access_log_ignore : null;
  const storedSlowMs =
    typeof row?.http_slow_ms === 'number' && Number.isInteger(row.http_slow_ms) ? row.http_slow_ms : null;

  const mode = storedMode ?? 'errors';
  const ignorePrefixes = storedIgnore !== null ? parseHttpAccessLogIgnoreInput(storedIgnore) : [];
  const slowMs = storedSlowMs ?? DEFAULT_HTTP_SLOW_MS;

  return {
    mode,
    storedMode,
    ignorePrefixes,
    storedIgnore,
    slowMs,
    storedSlowMs,
    modeSource: storedMode ? 'database' : 'default',
    ignoreSource: storedIgnore !== null ? 'database' : 'default',
    slowSource: storedSlowMs != null ? 'database' : 'default',
  };
}

export function resolveAllowUnsignedPolicy(db: RuntimePolicyDbLike | null): AllowUnsignedPolicy {
  const storedValue = db ? parseStoredBool(getStoredRuntimePolicyRow(db)?.allow_unsigned_plugins) : null;
  const resolved = boolPolicy(storedValue, true);
  return { allowByDefault: resolved.enabled, storedValue, configSource: resolved.configSource };
}

export function resolveModePackPolicy(db: RuntimePolicyDbLike | null): ModePackPolicy {
  const row = db ? getStoredRuntimePolicyRow(db) : null;
  const storedValue = parseStoredBool(row?.mode_packs_enabled);
  const storedShowXueanTab = parseStoredBool(row?.mode_pack_show_xuean_tab);
  const enabled = boolPolicy(storedValue, false);
  const showXueanTab = boolPolicy(storedShowXueanTab, false);
  return {
    enabled: enabled.enabled,
    storedValue,
    configSource: enabled.configSource,
    showXueanTab: showXueanTab.enabled,
    storedShowXueanTab,
    showXueanTabSource: showXueanTab.configSource,
  };
}

export function resolveRuntimePolicies(db: RuntimePolicyDbLike | null): RuntimePoliciesSnapshot {
  return {
    hookTelemetry: resolveHookTelemetryPolicy(db),
    httpAccessLog: resolveHttpAccessLogPolicy(db),
    allowUnsigned: resolveAllowUnsignedPolicy(db),
    modePacks: resolveModePackPolicy(db),
    answerChannel: resolveAnswerChannelPolicy(db),
  };
}

// ── 答题通道开关（阶段 2） ──────────────────────────────────────────

export interface AnswerChannelPolicyInput {
  mode?: AnswerChannelMode;
  read?: AnswerChannelReadMode;
  events?: AnswerChannelEventsMode;
  plugins?: boolean;
  sources?: Partial<Record<AnswerSourceType, Partial<AnswerChannelSourcePolicy>>>;
}

const ANSWER_CHANNEL_MODES: readonly AnswerChannelMode[] = ['off', 'shadow', 'dual', 'on'];
const ANSWER_CHANNEL_READ_MODES: readonly AnswerChannelReadMode[] = ['legacy', 'unified'];
const ANSWER_CHANNEL_EVENTS_MODES: readonly AnswerChannelEventsMode[] = ['legacy', 'dual', 'unified'];
const ANSWER_CHANNEL_SOURCE_WRITES: readonly AnswerChannelSourceWrite[] = ['legacy', 'shadow', 'answer'];
const ANSWER_CHANNEL_SOURCE_READS: readonly AnswerChannelSourceRead[] = ['legacy', 'projection'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readEnum<T extends string>(value: unknown, allowed: readonly T[], name: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new RuntimePolicyError(`${name} 必须是 ${allowed.join('、')} 之一`);
  }
  return value as T;
}

function isAnswerSourceKey(value: string): value is AnswerSourceType {
  return (ANSWER_SOURCE_TYPES as readonly string[]).includes(value);
}

function normalizeSampleRate(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new RuntimePolicyError(`${name} 必须是 0–1 之间的数字`);
  }
  return value;
}

/**
 * 严格校验管理员下发的 `answerChannel` 配置。
 *
 * 语义：**整份替换**（缺省字段回落默认），不与被存配置做字段合并 —— 与其它
 * 运行时策略的「patch 即新值」口径一致；`null` 表示清空配置回到全关。
 * 未知来源 / 未知字段直接拒绝（fail-closed），避免拼错来源名后静默不生效。
 */
export function normalizeAnswerChannelPolicyInput(raw: unknown): AnswerChannelPolicy {
  if (!isPlainObject(raw)) throw new RuntimePolicyError('answerChannel 必须是对象或 null');

  const knownKeys = new Set(['mode', 'read', 'events', 'plugins', 'sources']);
  for (const key of Object.keys(raw)) {
    if (!knownKeys.has(key)) throw new RuntimePolicyError(`answerChannel 含未知字段：${key}`);
  }

  const sources: Record<AnswerSourceType, AnswerChannelSourcePolicy> = {
    ...DEFAULT_ANSWER_CHANNEL_POLICY.sources,
  };
  if (raw.sources !== undefined) {
    if (!isPlainObject(raw.sources)) throw new RuntimePolicyError('answerChannel.sources 必须是对象');
    for (const [key, value] of Object.entries(raw.sources)) {
      if (!isAnswerSourceKey(key)) throw new RuntimePolicyError(`answerChannel.sources 含未知来源：${key}`);
      if (!isPlainObject(value)) throw new RuntimePolicyError(`answerChannel.sources.${key} 必须是对象`);
      const current = sources[key];
      sources[key] = {
        write:
          value.write === undefined
            ? current.write
            : readEnum(value.write, ANSWER_CHANNEL_SOURCE_WRITES, `answerChannel.sources.${key}.write`),
        read:
          value.read === undefined
            ? current.read
            : readEnum(value.read, ANSWER_CHANNEL_SOURCE_READS, `answerChannel.sources.${key}.read`),
        sampleRate:
          value.sampleRate === undefined
            ? current.sampleRate
            : normalizeSampleRate(value.sampleRate, `answerChannel.sources.${key}.sampleRate`),
      };
    }
  }

  return {
    mode:
      raw.mode === undefined
        ? DEFAULT_ANSWER_CHANNEL_POLICY.mode
        : readEnum(raw.mode, ANSWER_CHANNEL_MODES, 'answerChannel.mode'),
    read:
      raw.read === undefined
        ? DEFAULT_ANSWER_CHANNEL_POLICY.read
        : readEnum(raw.read, ANSWER_CHANNEL_READ_MODES, 'answerChannel.read'),
    events:
      raw.events === undefined
        ? DEFAULT_ANSWER_CHANNEL_POLICY.events
        : readEnum(raw.events, ANSWER_CHANNEL_EVENTS_MODES, 'answerChannel.events'),
    plugins: raw.plugins === undefined ? DEFAULT_ANSWER_CHANNEL_POLICY.plugins : raw.plugins === true,
    sources,
  };
}

/**
 * 读取已存配置。
 *
 * 坏 JSON / 非法字段一律按「未配置」处理并回落默认（全关）——
 * 宁可少双写，也不能让一个手改坏的配置把某个来源意外打开。
 */
export function resolveAnswerChannelPolicy(db: RuntimePolicyDbLike | null): ResolvedAnswerChannelPolicy {
  const row = db ? getStoredRuntimePolicyRow(db) : null;
  const raw = typeof row?.answer_channel_json === 'string' ? row.answer_channel_json : null;

  let storedValue: AnswerChannelPolicy | null = null;
  if (raw) {
    try {
      storedValue = normalizeAnswerChannelPolicyInput(JSON.parse(raw));
    } catch {
      storedValue = null;
    }
  }

  const policy = storedValue ?? DEFAULT_ANSWER_CHANNEL_POLICY;
  return {
    mode: policy.mode,
    read: policy.read,
    events: policy.events,
    plugins: policy.plugins,
    sources: { ...policy.sources },
    storedValue,
    configSource: storedValue ? 'database' : 'default',
  };
}

export interface RuntimePolicyPatch {
  hookTelemetryEnabled?: boolean | null;
  httpAccessLogMode?: HttpAccessLogMode | null;
  httpAccessLogIgnore?: string | null;
  httpSlowMs?: number | null;
  allowUnsignedByDefault?: boolean | null;
  modePacksEnabled?: boolean | null;
  modePackShowXueanTab?: boolean | null;
  /** 整份替换；`null` = 清空配置回到默认全关。 */
  answerChannel?: AnswerChannelPolicyInput | null;
}

function upsertColumn(db: RuntimePolicyDbLike, column: string, value: unknown): void {
  db.prepare(
    `INSERT INTO site_settings (id, ${column}) VALUES (?, ?)
     ON CONFLICT(id) DO UPDATE SET ${column} = excluded.${column}`,
  ).run(GLOBAL_ID, value);
}

function assertBoolOrNull(value: unknown, name: string): asserts value is boolean | null {
  if (value !== null && typeof value !== 'boolean') {
    throw new RuntimePolicyError(`${name} 必须是布尔值或 null`);
  }
}

export function setRuntimePolicies(db: RuntimePolicyDbLike, patch: RuntimePolicyPatch): RuntimePoliciesSnapshot {
  const keys = Object.keys(patch) as (keyof RuntimePolicyPatch)[];
  if (keys.length === 0 || keys.every((key) => patch[key] === undefined)) {
    throw new RuntimePolicyError('缺少要更新的运行时策略字段');
  }

  if (patch.hookTelemetryEnabled !== undefined) {
    assertBoolOrNull(patch.hookTelemetryEnabled, 'hookTelemetryEnabled');
    upsertColumn(
      db,
      'bridge_hook_telemetry',
      patch.hookTelemetryEnabled === null ? null : patch.hookTelemetryEnabled ? 1 : 0,
    );
  }
  if (patch.httpAccessLogMode !== undefined) {
    if (patch.httpAccessLogMode !== null && !['off', 'errors', 'all'].includes(patch.httpAccessLogMode)) {
      throw new RuntimePolicyError('httpAccessLogMode 必须是 off、errors、all 或 null');
    }
    upsertColumn(db, 'http_access_log_mode', patch.httpAccessLogMode);
  }
  if (patch.httpAccessLogIgnore !== undefined) {
    if (patch.httpAccessLogIgnore !== null && typeof patch.httpAccessLogIgnore !== 'string') {
      throw new RuntimePolicyError('httpAccessLogIgnore 必须是字符串或 null');
    }
    const stored =
      patch.httpAccessLogIgnore === null ? null : normalizeHttpAccessLogIgnoreInput(patch.httpAccessLogIgnore);
    upsertColumn(db, 'http_access_log_ignore', stored === '' ? '' : stored);
  }
  if (patch.httpSlowMs !== undefined) {
    if (patch.httpSlowMs !== null) {
      upsertColumn(db, 'http_slow_ms', normalizeHttpSlowMs(patch.httpSlowMs));
    } else {
      upsertColumn(db, 'http_slow_ms', null);
    }
  }
  if (patch.allowUnsignedByDefault !== undefined) {
    assertBoolOrNull(patch.allowUnsignedByDefault, 'allowUnsignedByDefault');
    upsertColumn(
      db,
      'allow_unsigned_plugins',
      patch.allowUnsignedByDefault === null ? null : patch.allowUnsignedByDefault ? 1 : 0,
    );
  }
  if (patch.modePacksEnabled !== undefined) {
    assertBoolOrNull(patch.modePacksEnabled, 'modePacksEnabled');
    upsertColumn(db, 'mode_packs_enabled', patch.modePacksEnabled === null ? null : patch.modePacksEnabled ? 1 : 0);
  }
  if (patch.modePackShowXueanTab !== undefined) {
    assertBoolOrNull(patch.modePackShowXueanTab, 'modePackShowXueanTab');
    upsertColumn(
      db,
      'mode_pack_show_xuean_tab',
      patch.modePackShowXueanTab === null ? null : patch.modePackShowXueanTab ? 1 : 0,
    );
  }
  if (patch.answerChannel !== undefined) {
    upsertColumn(
      db,
      'answer_channel_json',
      patch.answerChannel === null ? null : JSON.stringify(normalizeAnswerChannelPolicyInput(patch.answerChannel)),
    );
  }
  return resolveRuntimePolicies(db);
}

export function tryResolveRuntimePoliciesFromKernel(getDb: () => RuntimePolicyDbLike | null): RuntimePoliciesSnapshot {
  try {
    return resolveRuntimePolicies(getDb());
  } catch {
    return resolveRuntimePolicies(null);
  }
}
