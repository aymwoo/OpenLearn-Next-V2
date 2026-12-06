/**
 * 学案内容字段的插件编辑器替换：选型、冲突、回退与沙箱协议。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { usePluginHostStore } from '../../../../plugin-host/plugin-host-store';
import { applyFieldCall, resolveXueanFieldEditor, XueanFieldEditor } from '../XueanFieldEditor';
import {
  XUEAN_FIELD_MAX_LENGTH,
  XUEAN_FIELD_VIEW_VALUE_LIMIT,
} from '../../../../../packages/core/activity-contract/editor-fields';

const SLOT = 'xuean.activity.editor.field';

function registerFieldEditor(config: Record<string, unknown>) {
  usePluginHostStore.getState().registerExtensionPoint(
    SLOT as never,
    {
      pluginId: 'ext-markdown',
      label: 'Markdown 编辑器',
      component: () => null,
      ...config,
    } as never,
  );
}

function resetExtensions() {
  usePluginHostStore.setState({ extensionPoints: new Map() });
}

const fallback = <textarea aria-label="阅读内容" defaultValue="" />;

function renderEditor(overrides: Record<string, unknown> = {}) {
  return render(
    <XueanFieldEditor
      activityType="reading"
      fieldId="reading.content"
      value=""
      onChange={vi.fn()}
      activity={null}
      lessonId="lesson-1"
      fallback={fallback}
      {...overrides}
    />,
  );
}

afterEach(() => {
  cleanup();
  resetExtensions();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('resolveXueanFieldEditor', () => {
  const base = { label: 'x', component: () => null, pluginId: 'p' } as never;
  const withSlot = (id: string, activityType: string, fieldId: string) =>
    ({
      ...(base as object),
      id,
      slotProps: { activityType, fieldId },
    }) as never;

  it('按 activityType + fieldId 精确匹配', () => {
    const extensions = [withSlot('a', 'reading', 'reading.content'), withSlot('b', 'discussion', 'discussion.prompt')];
    expect(resolveXueanFieldEditor(extensions, 'reading', 'reading.content')?.winner.id).toBe('a');
    expect(resolveXueanFieldEditor(extensions, 'reading', 'discussion.prompt')).toBeNull();
  });

  it('priority 大者胜，同值时后注册者胜', () => {
    const low = { ...(withSlot('low', 'reading', 'reading.content') as object), priority: 1 } as never;
    const high = { ...(withSlot('high', 'reading', 'reading.content') as object), priority: 9 } as never;
    expect(resolveXueanFieldEditor([high, low], 'reading', 'reading.content')?.winner.id).toBe('high');

    const first = withSlot('first', 'reading', 'reading.content');
    const second = withSlot('second', 'reading', 'reading.content');
    const resolved = resolveXueanFieldEditor([first, second], 'reading', 'reading.content');
    expect(resolved?.winner.id).toBe('second');
    expect(resolved?.candidates).toHaveLength(2);
  });
});

describe('applyFieldCall', () => {
  it('field.ready 触发就绪回调', () => {
    const onReady = vi.fn();
    expect(applyFieldCall({ op: 'field.ready', args: [] }, { onReady, onChange: vi.fn() })).toEqual({
      handled: true,
      value: true,
    });
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('field.change 回写字符串并拒绝非法值', () => {
    const onChange = vi.fn();
    const handlers = { onReady: vi.fn(), onChange };
    expect(applyFieldCall({ op: 'field.change', args: ['新内容'] }, handlers)).toEqual({ handled: true, value: true });
    expect(onChange).toHaveBeenCalledWith('新内容');

    expect(applyFieldCall({ op: 'field.change', args: [42] }, handlers).handled).toBe(true);
    expect(
      applyFieldCall({ op: 'field.change', args: ['a'.repeat(XUEAN_FIELD_MAX_LENGTH + 1)] }, handlers).error,
    ).toBeTruthy();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('其它 op 交回通用白名单', () => {
    expect(applyFieldCall({ op: 'api.get', args: [] }, { onReady: vi.fn(), onChange: vi.fn() })).toEqual({
      handled: false,
    });
  });
});

describe('XueanFieldEditor', () => {
  it('没有插件贡献时渲染原生编辑器', () => {
    renderEditor();
    expect(screen.getByLabelText('阅读内容')).toBeTruthy();
  });

  it('inline 插件接管字段并接收受控 value / onChange', () => {
    registerFieldEditor({
      id: 'inline',
      slotProps: { activityType: 'reading', fieldId: 'reading.content' },
      component: (props: { value: string; onChange: (next: string) => void }) => (
        <input aria-label="插件编辑器" value={props.value} onChange={(event) => props.onChange(event.target.value)} />
      ),
    });
    const onChange = vi.fn();
    renderEditor({ value: '旧值', onChange });

    expect(screen.queryByLabelText('阅读内容')).toBeNull();
    fireEvent.change(screen.getByLabelText('插件编辑器'), { target: { value: '新值' } });
    expect(onChange).toHaveBeenCalledWith('新值');
  });

  it('多贡献按 priority 取唯一生效者并告警', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    registerFieldEditor({
      id: 'low',
      priority: 1,
      slotProps: { activityType: 'reading', fieldId: 'reading.content' },
      component: () => <span>低优先级编辑器</span>,
    });
    registerFieldEditor({
      id: 'high',
      pluginId: 'ext-markdown-2',
      priority: 5,
      slotProps: { activityType: 'reading', fieldId: 'reading.content' },
      component: () => <span>高优先级编辑器</span>,
    });
    renderEditor();

    expect(screen.getByText('高优先级编辑器')).toBeTruthy();
    expect(screen.queryByText('低优先级编辑器')).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('沙箱视图内容超过阈值时不替换并回退原生编辑器', () => {
    registerFieldEditor({
      id: 'view',
      view: 'views/editor.html',
      slotProps: { activityType: 'reading', fieldId: 'reading.content' },
    });
    renderEditor({ value: 'a'.repeat(XUEAN_FIELD_VIEW_VALUE_LIMIT + 1) });

    expect(screen.getByLabelText('阅读内容')).toBeTruthy();
    expect(screen.getByText('内容过长，已使用内置编辑器')).toBeTruthy();
  });

  it('沙箱视图超时未就绪时回退原生编辑器', () => {
    vi.useFakeTimers();
    registerFieldEditor({
      id: 'view',
      view: 'views/editor.html',
      slotProps: { activityType: 'reading', fieldId: 'reading.content' },
    });
    renderEditor();

    act(() => {
      vi.advanceTimersByTime(8000);
    });

    expect(screen.getByLabelText('阅读内容')).toBeTruthy();
    expect(screen.getByText('插件编辑器加载超时，已回退内置编辑器')).toBeTruthy();
  });

  it('插件声明 impliesFormat 时提示教师确认 Markdown 标记', () => {
    registerFieldEditor({
      id: 'inline',
      slotProps: {
        activityType: 'reading',
        fieldId: 'reading.content',
        impliesFormat: 'markdown',
      },
      component: () => <span>插件编辑器</span>,
    });
    renderEditor();

    expect(screen.getByText('该编辑器建议此字段按 Markdown 渲染，保存前可勾选下方开关。')).toBeTruthy();
  });
});
