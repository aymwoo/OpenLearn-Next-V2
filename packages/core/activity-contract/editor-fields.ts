/**
 * 学案内容字段与字段格式标记。
 *
 * 教师端编辑、学生端渲染与服务端校验共用这份清单，避免三处各自硬编码字段名：
 * - 字段值仍是 `lesson_activities.config_json.<configKey>` 里的字符串；
 * - 字段是否按 Markdown 渲染记在 `config_json.__fieldFormat.<configKey>`，
 *   缺省（或写 `text`）表示纯文本 —— 历史数据零迁移，各活动类型的解析器
 *   只读取自己的业务键，多出的保留键不影响它们。
 *
 * 该保留键同时是 PR-2「字段级编辑器替换」的契约基础（`xuean.activity.editor.field`
 * 的 `fieldId` 与字段能力清单 API 都从这里派生）。
 */

/** `config_json` 里的字段格式保留键（双下划线前缀表示宿主保留）。 */
export const XUEAN_FIELD_FORMAT_KEY = '__fieldFormat' as const;

/** 单个内容字段的字符上限：前端 `maxLength`、插件回写与服务端校验同口径。 */
export const XUEAN_FIELD_MAX_LENGTH = 20000;

/**
 * 沙箱 `view` 编辑器可承载的字段值上限（字符）。
 *
 * 槽位上下文按 64KB 序列化，长文本加上 JSON 包装会逼近上限；超过该阈值时
 * 宿主不启用沙箱编辑器，直接回退原生 textarea，避免截断后回写丢内容。
 * inline 插件编辑器不走 postMessage，不受此限。
 */
export const XUEAN_FIELD_VIEW_VALUE_LIMIT = 16000;

export type XueanFieldFormat = 'markdown' | 'text';

export interface XueanEditorFieldDescriptor {
  /** 完整限定名，形如 `reading.content`（`<activityType>.<configKey>`）。 */
  fieldId: string;
  activityType: string;
  /** `config_json` 里的业务键。 */
  configKey: string;
  label: string;
  labelEn: string;
  maxLength: number;
  /** 该字段是否支持按 Markdown 渲染（学生端据此走 Markdown 渲染器）。 */
  supportsFormat: boolean;
}

/** 可格式化的学案内容字段白名单（顺序即教师端展示顺序）。 */
export const XUEAN_EDITOR_FIELDS = [
  {
    fieldId: 'reading.content',
    activityType: 'reading',
    configKey: 'content',
    label: '阅读内容',
    labelEn: 'Reading content',
    maxLength: XUEAN_FIELD_MAX_LENGTH,
    supportsFormat: true,
  },
  {
    fieldId: 'submission.instructions',
    activityType: 'submission',
    configKey: 'instructions',
    label: '练习要求',
    labelEn: 'Assignment instructions',
    maxLength: XUEAN_FIELD_MAX_LENGTH,
    supportsFormat: true,
  },
  {
    fieldId: 'survey.description',
    activityType: 'survey',
    configKey: 'description',
    label: '调查说明',
    labelEn: 'Survey description',
    maxLength: XUEAN_FIELD_MAX_LENGTH,
    supportsFormat: true,
  },
  {
    fieldId: 'form.description',
    activityType: 'form',
    configKey: 'description',
    label: '填表说明',
    labelEn: 'Form description',
    maxLength: XUEAN_FIELD_MAX_LENGTH,
    supportsFormat: true,
  },
  {
    fieldId: 'discussion.prompt',
    activityType: 'discussion',
    configKey: 'prompt',
    label: '讨论话题',
    labelEn: 'Discussion prompt',
    maxLength: XUEAN_FIELD_MAX_LENGTH,
    supportsFormat: true,
  },
] as const satisfies readonly XueanEditorFieldDescriptor[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 白名单字段的完整限定名联合类型（插件按它做 `fieldId` 精确匹配）。 */
export type XueanEditorFieldId = (typeof XUEAN_EDITOR_FIELDS)[number]['fieldId'];

/** 按完整限定名查字段；未知字段返回 null。 */
export function findXueanEditorField(fieldId: string): XueanEditorFieldDescriptor | null {
  return XUEAN_EDITOR_FIELDS.find((item) => item.fieldId === fieldId) ?? null;
}

/** 按完整限定名取字段；用于调用点已知字段存在的场景（缺失即契约漂移，直接抛错）。 */
export function requireXueanEditorField(fieldId: XueanEditorFieldId): XueanEditorFieldDescriptor {
  const found = findXueanEditorField(fieldId);
  if (!found) throw new Error(`[xuean] 未知内容字段: ${fieldId}`);
  return found;
}

/** 某活动类型下的可格式化字段；非内置类型返回空数组。 */
export function xueanEditorFieldsFor(activityType: string): readonly XueanEditorFieldDescriptor[] {
  return XUEAN_EDITOR_FIELDS.filter((item) => item.activityType === activityType);
}

/** 读字段格式标记；缺省、非法或非白名单字段一律视为 `text`。 */
export function readXueanFieldFormat(
  config: Record<string, unknown> | null | undefined,
  configKey: string,
): XueanFieldFormat {
  if (!isRecord(config)) return 'text';
  const raw = config[XUEAN_FIELD_FORMAT_KEY];
  if (!isRecord(raw)) return 'text';
  return raw[configKey] === 'markdown' ? 'markdown' : 'text';
}

/**
 * 写入字段格式标记（纯函数）。
 *
 * 切回 `text` 时删除该键；整张格式表为空时连保留键一起删除，
 * 让「纯文本活动」的 `config_json` 与旧数据完全一致。
 */
export function withXueanFieldFormat(
  config: Record<string, unknown>,
  configKey: string,
  format: XueanFieldFormat,
): Record<string, unknown> {
  const raw = config[XUEAN_FIELD_FORMAT_KEY];
  const next: Record<string, unknown> = isRecord(raw) ? { ...raw } : {};
  if (format === 'markdown') next[configKey] = 'markdown';
  else delete next[configKey];

  const nextConfig = { ...config };
  if (Object.keys(next).length > 0) nextConfig[XUEAN_FIELD_FORMAT_KEY] = next;
  else delete nextConfig[XUEAN_FIELD_FORMAT_KEY];
  return nextConfig;
}

/**
 * 服务端归一化：只保留该活动类型白名单字段上的合法 `markdown` 标记。
 *
 * 插件或旧客户端可能塞入任意键 / 非法值，这里统一清洗；
 * 非内置活动类型不处理（插件自己的 config 由插件负责）。
 */
export function sanitizeXueanFieldFormat(
  config: Record<string, unknown>,
  activityType: string,
): { config: Record<string, unknown>; changed: boolean } {
  const fields = xueanEditorFieldsFor(activityType);
  if (fields.length === 0 || !(XUEAN_FIELD_FORMAT_KEY in config)) return { config, changed: false };

  const raw = config[XUEAN_FIELD_FORMAT_KEY];
  const next: Record<string, unknown> = {};
  if (isRecord(raw)) {
    for (const field of fields) {
      if (raw[field.configKey] === 'markdown') next[field.configKey] = 'markdown';
    }
  }

  const nextConfig = { ...config };
  if (Object.keys(next).length > 0) nextConfig[XUEAN_FIELD_FORMAT_KEY] = next;
  else delete nextConfig[XUEAN_FIELD_FORMAT_KEY];

  const changed = JSON.stringify(nextConfig[XUEAN_FIELD_FORMAT_KEY] ?? null) !== JSON.stringify(raw ?? null);
  return { config: nextConfig, changed };
}

/** 校验该活动类型的白名单字段是否超出字符上限。 */
export function validateXueanFieldLength(
  config: Record<string, unknown>,
  activityType: string,
): { ok: true } | { ok: false; fieldId: string; maxLength: number; length: number; label: string; labelEn: string } {
  for (const field of xueanEditorFieldsFor(activityType)) {
    const value = config[field.configKey];
    if (typeof value === 'string' && value.length > field.maxLength) {
      return {
        ok: false,
        fieldId: field.fieldId,
        maxLength: field.maxLength,
        length: value.length,
        label: field.label,
        labelEn: field.labelEn,
      };
    }
  }
  return { ok: true };
}
