/**
 * 统一答题通道 · 插件活动类型注册表（阶段 1 骨架）。
 *
 * 扩展点见优化计划 §8：第三方插件通过 `registerAnswerType` 注册新的题型
 * （配置校验 / 题目构建 / 判分 / 聚合），宿主在这四类钩子上校验权限与数据边界。
 *
 * 阶段 1 只做「注册与静态校验」，不接插件宿主、不落审计：
 * - `type` 必须形如 `plugin:<manifestId>:<localType>`，且前缀与 manifest 一致；
 * - 插件声明的 `capabilities` 必须是 manifest `capabilitiesProposed` 的子集（收窄，不可自增）；
 * - `teacherConfigSchema` 必须是结构合法的 JSON Schema 子集（仓库未引入 `ajv`，
 *   这里做保守的结构校验：对象、`type` 合法、关键词层级正确；完整编译校验推迟到
 *   阶段 5 引入 schema 编译器时补，见计划 §8.2 第 3 条）；
 * - 重复注册直接拒绝（与 `event-routing.ts` 的重复路由策略一致）。
 */
import type { AnswerItemType } from '../../../packages/core/answer-contract/index.js';

export interface AnswerTypeItemSpec {
  itemKey: string;
  type: AnswerItemType;
  payload: unknown;
  /** 仅服务端可见；宿主负责落 `answer_items.answer_key_json`。 */
  answerKey?: unknown;
  maxScore: number;
}

export interface AnswerGradeInput {
  itemKey: string;
  type: AnswerItemType;
  payload: unknown;
  answerKey: unknown;
  response: unknown;
  maxScore: number;
}

export interface AnswerGradeResult {
  score: number | null;
  isCorrect?: boolean | null;
  feedback?: string;
}

export interface AnswerAggregateInput {
  items: Array<{ itemKey: string; type: AnswerItemType; payload: unknown; maxScore: number }>;
  /** 去标识行：宿主已剔除 studentId / anon_key，插件拿不到个体身份。 */
  rows: Array<{ itemKey: string; response: unknown; score: number | null; isCorrect: boolean | null }>;
  totalParticipants: number;
}

/** 聚合块（阶段 4 统一实现 count / distribution / accuracy / score / words / curated）。 */
export interface AnswerAggregateBlock {
  kind: string;
  [key: string]: unknown;
}

export interface AnswerTypeProvider {
  /** `plugin:<manifestId>:<localType>` */
  readonly type: string;
  readonly version: number;
  readonly capabilities: readonly string[];
  readonly teacherConfigSchema: Readonly<Record<string, unknown>>;
  validateConfig(config: unknown): { ok: true; config: Record<string, unknown> } | { ok: false; error: string };
  buildItems(config: Record<string, unknown>): AnswerTypeItemSpec[];
  grade(input: AnswerGradeInput): AnswerGradeResult;
  aggregate(input: AnswerAggregateInput): AnswerAggregateBlock[];
}

/** 注册所需的 manifest 片段（来自插件 manifest，不由插件自报）。 */
export interface AnswerTypeManifestRef {
  readonly id: string;
  readonly capabilitiesProposed: readonly string[];
}

/**
 * 声明式插件题型（阶段 5）。
 *
 * 插件与宿主之间不传函数（worker / process 隔离下不可序列化），而是提交一份
 * **纯数据**声明：题目模板 + 判分模式 + 教师配置 schema。宿主据此生成 provider，
 * 保证插件既拿不到 DB 句柄，也无法在判分之外写分。
 */
export interface DeclarativeAnswerTypeSpec {
  readonly type: string;
  readonly version: number;
  readonly title: string;
  readonly teacherConfigSchema: Readonly<Record<string, unknown>>;
  /** 学生端 sandbox 渲染入口（同源相对路径或以 `/` 开头的站内路径）。 */
  readonly studentRendererUrl?: string | null;
  readonly items: ReadonlyArray<{
    readonly itemKey: string;
    readonly type: string;
    readonly payload?: unknown;
    /** 仅服务端可见，永不进入学生 DTO。 */
    readonly answerKey?: unknown;
    readonly maxScore?: number;
  }>;
  /** `exact`：响应与 answerKey 深比较；`manual`：只登记待人工批改。 */
  readonly grading: { readonly mode: 'exact' | 'manual' };
}

export const ANSWER_TYPE_REGISTER_CAPABILITY = 'answer:type:register';

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
}

/**
 * 把声明式 spec 编译成宿主可执行的 provider。
 *
 * 安全边界：
 * - `buildItems` 返回的 `answerKey` 只会被宿主写进 `answer_items.answer_key_json`；
 * - `grade` 是插件参与判分的**唯一**入口，返回值被宿主裁剪为 `{score,isCorrect,feedback}`；
 * - `aggregate` 只收到去标识行，无法反推个体身份。
 */
export function createDeclarativeAnswerTypeProvider(spec: DeclarativeAnswerTypeSpec): AnswerTypeProvider {
  const items = [...spec.items];
  return {
    type: spec.type,
    version: Number.isFinite(spec.version) ? spec.version : 1,
    capabilities: [ANSWER_TYPE_REGISTER_CAPABILITY],
    teacherConfigSchema: spec.teacherConfigSchema,
    validateConfig(config) {
      if (config === undefined) return { ok: true, config: {} };
      if (!isPlainObject(config)) return { ok: false, error: 'config 必须是对象' };
      return { ok: true, config };
    },
    buildItems: () =>
      items.map((item) => ({
        itemKey: item.itemKey,
        type: item.type as AnswerTypeItemSpec['type'],
        payload: item.payload ?? null,
        answerKey: item.answerKey,
        maxScore: Number.isFinite(item.maxScore) ? Number(item.maxScore) : 0,
      })),
    grade(input) {
      if (spec.grading.mode === 'manual') {
        return { score: null, isCorrect: null, feedback: '待教师批改' };
      }
      const expected = stableJson(input.answerKey ?? null);
      const actual = stableJson(input.response ?? null);
      const correct = expected === actual;
      return { score: correct ? input.maxScore : 0, isCorrect: correct };
    },
    aggregate({ rows, totalParticipants }) {
      const counts = new Map<string, number>();
      let correct = 0;
      let decided = 0;
      for (const row of rows) {
        counts.set(row.itemKey, (counts.get(row.itemKey) ?? 0) + 1);
        if (row.isCorrect === true || row.isCorrect === false) {
          decided += 1;
          if (row.isCorrect) correct += 1;
        }
      }
      return [
        { kind: 'count', total: totalParticipants },
        {
          kind: 'distribution',
          buckets: [...counts.entries()].map(([itemKey, count]) => ({ itemKey, count })),
        },
        { kind: 'accuracy', ratio: decided > 0 ? correct / decided : null },
      ];
    },
  };
}

export type RegisterAnswerTypeFailureCode =
  'INVALID_PROVIDER' | 'INVALID_TYPE_PREFIX' | 'UNDECLARED_CAPABILITY' | 'INVALID_SCHEMA' | 'TYPE_EXISTS';

export type RegisterAnswerTypeResult =
  { ok: true; type: string } | { ok: false; code: RegisterAnswerTypeFailureCode; message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const JSON_SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

/**
 * 保守的 JSON Schema 结构校验：只检查「是不是一个能编译的对象」，
 * 不实现完整草案校验（仓库无 ajv，引入依赖不在阶段 1 范围内）。
 */
export function isCompilableJsonSchema(value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (typeof value === 'boolean') return true;
  if (!isPlainObject(value)) return false;
  if ('type' in value) {
    const type = value.type;
    if (typeof type === 'string') {
      if (!JSON_SCHEMA_TYPES.has(type)) return false;
    } else if (Array.isArray(type)) {
      if (type.length === 0 || !type.every((item) => typeof item === 'string' && JSON_SCHEMA_TYPES.has(item))) {
        return false;
      }
    } else {
      return false;
    }
  }
  if ('properties' in value && value.properties !== undefined) {
    if (!isPlainObject(value.properties)) return false;
    for (const child of Object.values(value.properties)) {
      if (!isCompilableJsonSchema(child, depth + 1)) return false;
    }
  }
  if ('items' in value && value.items !== undefined && !isCompilableJsonSchema(value.items, depth + 1)) {
    return false;
  }
  for (const combinator of ['oneOf', 'anyOf', 'allOf'] as const) {
    const branch = value[combinator];
    if (branch === undefined) continue;
    if (!Array.isArray(branch) || branch.length === 0) return false;
    if (!branch.every((child) => isCompilableJsonSchema(child, depth + 1))) return false;
  }
  return true;
}

export class AnswerTypeRegistry {
  private readonly providers = new Map<string, AnswerTypeProvider>();

  /**
   * 注册插件题型。`manifest` 必须来自插件宿主（可信来源），
   * 插件自报的 id / capabilities 不参与校验。
   */
  register(provider: AnswerTypeProvider, manifest: AnswerTypeManifestRef): RegisterAnswerTypeResult {
    if (!provider || typeof provider.type !== 'string' || !provider.type) {
      return { ok: false, code: 'INVALID_PROVIDER', message: 'provider.type 必填' };
    }
    if (!manifest?.id) {
      return { ok: false, code: 'INVALID_PROVIDER', message: 'manifest.id 必填' };
    }
    const prefix = `plugin:${manifest.id}:`;
    if (!provider.type.startsWith(prefix) || provider.type.length === prefix.length) {
      return {
        ok: false,
        code: 'INVALID_TYPE_PREFIX',
        message: `题型 ${provider.type} 必须以 ${prefix} 开头`,
      };
    }
    const declared = new Set(manifest.capabilitiesProposed ?? []);
    const undeclared = (provider.capabilities ?? []).filter((capability) => !declared.has(capability));
    if (undeclared.length > 0) {
      return {
        ok: false,
        code: 'UNDECLARED_CAPABILITY',
        message: `能力未在 manifest 声明：${undeclared.join(', ')}`,
      };
    }
    if (!isCompilableJsonSchema(provider.teacherConfigSchema)) {
      return { ok: false, code: 'INVALID_SCHEMA', message: 'teacherConfigSchema 不是合法的 JSON Schema' };
    }
    if (this.providers.has(provider.type)) {
      return { ok: false, code: 'TYPE_EXISTS', message: `题型 ${provider.type} 已注册` };
    }
    this.providers.set(provider.type, provider);
    return { ok: true, type: provider.type };
  }

  /** 只允许卸载自己（插件）注册的题型；`manifestId` 不匹配时返回 false。 */
  unregister(type: string, manifestId: string): boolean {
    if (!this.providers.has(type)) return false;
    if (!type.startsWith(`plugin:${manifestId}:`)) return false;
    return this.providers.delete(type);
  }

  get(type: string): AnswerTypeProvider | undefined {
    return this.providers.get(type);
  }

  list(): ReadonlyArray<AnswerTypeProvider> {
    return Array.from(this.providers.values());
  }

  clear(): void {
    this.providers.clear();
  }
}

/** 进程级注册表（阶段 5 由插件宿主注入 provider；当前没有调用方）。 */
export const answerTypeRegistry = new AnswerTypeRegistry();
