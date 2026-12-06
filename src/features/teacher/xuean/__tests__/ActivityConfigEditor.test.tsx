/**
 * 学案活动内容字段：字符上限 + 「按 Markdown 渲染」字段级开关。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ActivityConfigEditor } from '../ActivityConfigEditor';
import {
  XUEAN_FIELD_FORMAT_KEY,
  XUEAN_FIELD_MAX_LENGTH,
} from '../../../../../packages/core/activity-contract/editor-fields';

const CASES = [
  { type: 'reading', fieldLabel: '阅读内容', configKey: 'content' },
  { type: 'submission', fieldLabel: '练习要求', configKey: 'instructions' },
  { type: 'survey', fieldLabel: '调查说明', configKey: 'description' },
  { type: 'form', fieldLabel: '填表说明', configKey: 'description' },
  { type: 'discussion', fieldLabel: '讨论话题', configKey: 'prompt' },
] as const;

afterEach(() => cleanup());

describe('ActivityConfigEditor — 字段格式开关', () => {
  for (const item of CASES) {
    it(`${item.type}：默认纯文本，勾选后写入 __fieldFormat.${item.configKey}`, () => {
      const onChange = vi.fn();
      render(<ActivityConfigEditor type={item.type} value={{}} onChange={onChange} />);

      const toggle = screen.getByLabelText(`${item.fieldLabel}按 Markdown 渲染`) as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      expect(screen.getByText('学生端按纯文本展示')).toBeTruthy();

      fireEvent.click(toggle);
      expect(onChange).toHaveBeenCalledWith({ [XUEAN_FIELD_FORMAT_KEY]: { [item.configKey]: 'markdown' } });
    });

    it(`${item.type}：已标记 markdown 时回显勾选，并可切回纯文本`, () => {
      const onChange = vi.fn();
      const value = { [XUEAN_FIELD_FORMAT_KEY]: { [item.configKey]: 'markdown' } };
      render(<ActivityConfigEditor type={item.type} value={value} onChange={onChange} />);

      const toggle = screen.getByLabelText(`${item.fieldLabel}按 Markdown 渲染`) as HTMLInputElement;
      expect(toggle.checked).toBe(true);
      expect(screen.getByText('学生端按 Markdown 排版')).toBeTruthy();

      fireEvent.click(toggle);
      expect(onChange).toHaveBeenCalledWith({});
    });

    it(`${item.type}：内容输入框带 20000 字符上限`, () => {
      render(<ActivityConfigEditor type={item.type} value={{}} onChange={vi.fn()} />);
      expect(screen.getByLabelText(item.fieldLabel).getAttribute('maxlength')).toBe(String(XUEAN_FIELD_MAX_LENGTH));
    });
  }

  it('切换格式不丢业务键', () => {
    const onChange = vi.fn();
    render(
      <ActivityConfigEditor
        type="reading"
        value={{ content: '正文', url: 'https://example.com' }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByLabelText('阅读内容按 Markdown 渲染'));
    expect(onChange).toHaveBeenCalledWith({
      content: '正文',
      url: 'https://example.com',
      [XUEAN_FIELD_FORMAT_KEY]: { content: 'markdown' },
    });
  });
});
