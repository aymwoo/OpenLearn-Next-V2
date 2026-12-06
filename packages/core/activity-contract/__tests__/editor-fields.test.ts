/**
 * 学案内容字段与 `__fieldFormat` 格式标记的共享契约。
 */
import { describe, expect, it } from 'vitest';
import {
  XUEAN_EDITOR_FIELDS,
  XUEAN_FIELD_FORMAT_KEY,
  XUEAN_FIELD_MAX_LENGTH,
  findXueanEditorField,
  readXueanFieldFormat,
  sanitizeXueanFieldFormat,
  validateXueanFieldLength,
  withXueanFieldFormat,
  xueanEditorFieldsFor,
} from '../editor-fields.js';

describe('XUEAN_EDITOR_FIELDS', () => {
  it('覆盖 5 个内容字段且 fieldId 唯一', () => {
    expect(XUEAN_EDITOR_FIELDS.map((field) => field.fieldId)).toEqual([
      'reading.content',
      'submission.instructions',
      'survey.description',
      'form.description',
      'discussion.prompt',
    ]);
    expect(new Set(XUEAN_EDITOR_FIELDS.map((field) => field.fieldId)).size).toBe(XUEAN_EDITOR_FIELDS.length);
  });

  it('按活动类型与完整限定名索引', () => {
    expect(xueanEditorFieldsFor('reading').map((field) => field.configKey)).toEqual(['content']);
    expect(xueanEditorFieldsFor('quiz')).toEqual([]);
    expect(findXueanEditorField('discussion.prompt')?.configKey).toBe('prompt');
    expect(findXueanEditorField('discussion.unknown')).toBeNull();
  });
});

describe('readXueanFieldFormat', () => {
  it('缺省与非法值一律视为纯文本', () => {
    expect(readXueanFieldFormat({ content: '# 标题' }, 'content')).toBe('text');
    expect(readXueanFieldFormat({ [XUEAN_FIELD_FORMAT_KEY]: null }, 'content')).toBe('text');
    expect(readXueanFieldFormat({ [XUEAN_FIELD_FORMAT_KEY]: { content: 'rich' } }, 'content')).toBe('text');
    expect(readXueanFieldFormat(null, 'content')).toBe('text');
  });

  it('读取 markdown 标记', () => {
    expect(readXueanFieldFormat({ [XUEAN_FIELD_FORMAT_KEY]: { content: 'markdown' } }, 'content')).toBe('markdown');
  });
});

describe('withXueanFieldFormat', () => {
  it('写入 markdown 并保留其它业务键', () => {
    const next = withXueanFieldFormat({ content: '正文', url: 'https://example.com' }, 'content', 'markdown');
    expect(next).toEqual({
      content: '正文',
      url: 'https://example.com',
      [XUEAN_FIELD_FORMAT_KEY]: { content: 'markdown' },
    });
  });

  it('切回纯文本时删除标记，空表连保留键一起删除', () => {
    const withMarkdown = withXueanFieldFormat({ content: '正文' }, 'content', 'markdown');
    expect(withXueanFieldFormat(withMarkdown, 'content', 'text')).toEqual({ content: '正文' });
  });

  it('只清理目标字段，不动同表其它字段', () => {
    const config = { [XUEAN_FIELD_FORMAT_KEY]: { content: 'markdown', description: 'markdown' } };
    expect(withXueanFieldFormat(config, 'content', 'text')).toEqual({
      [XUEAN_FIELD_FORMAT_KEY]: { description: 'markdown' },
    });
  });
});

describe('sanitizeXueanFieldFormat', () => {
  it('只保留该活动类型白名单字段上的 markdown 标记', () => {
    const { config, changed } = sanitizeXueanFieldFormat(
      {
        description: '说明',
        [XUEAN_FIELD_FORMAT_KEY]: { description: 'markdown', prompt: 'markdown', extra: 'markdown' },
      },
      'survey',
    );
    expect(changed).toBe(true);
    expect(config[XUEAN_FIELD_FORMAT_KEY]).toEqual({ description: 'markdown' });
  });

  it('标记全被清掉时删除保留键', () => {
    const { config, changed } = sanitizeXueanFieldFormat(
      { content: '正文', [XUEAN_FIELD_FORMAT_KEY]: { prompt: 'markdown', content: 'text' } },
      'reading',
    );
    expect(changed).toBe(true);
    expect(config).toEqual({ content: '正文' });
  });

  it('非内置活动类型与无标记时原样返回', () => {
    const pluginConfig = { [XUEAN_FIELD_FORMAT_KEY]: { experiment: 'markdown' } };
    expect(sanitizeXueanFieldFormat(pluginConfig, '@acme/lab:experiment')).toEqual({
      config: pluginConfig,
      changed: false,
    });
    const plain = { content: '正文' };
    expect(sanitizeXueanFieldFormat(plain, 'reading')).toEqual({ config: plain, changed: false });
  });
});

describe('validateXueanFieldLength', () => {
  it('等于上限通过、超出一个字符失败', () => {
    expect(validateXueanFieldLength({ content: 'a'.repeat(XUEAN_FIELD_MAX_LENGTH) }, 'reading')).toEqual({ ok: true });
    const tooLong = validateXueanFieldLength({ content: 'a'.repeat(XUEAN_FIELD_MAX_LENGTH + 1) }, 'reading');
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.fieldId).toBe('reading.content');
      expect(tooLong.length).toBe(XUEAN_FIELD_MAX_LENGTH + 1);
    }
  });

  it('只校验本活动类型自己的字段', () => {
    expect(validateXueanFieldLength({ content: 'a'.repeat(XUEAN_FIELD_MAX_LENGTH + 1) }, 'discussion')).toEqual({
      ok: true,
    });
    expect(
      validateXueanFieldLength({ content: 'a'.repeat(XUEAN_FIELD_MAX_LENGTH + 1) }, '@acme/lab:experiment'),
    ).toEqual({ ok: true });
  });
});
