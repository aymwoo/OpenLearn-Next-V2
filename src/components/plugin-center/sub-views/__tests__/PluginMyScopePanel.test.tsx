/**
 * @vitest-environment jsdom
 *
 * Issue IL0WSX：教师「我的插件」面板。
 * - 全局停用插件显示「管理员已停用」且开关禁用；
 * - 普通切换直接调用 onSetScope；
 * - 课堂进行中切换必须经原生 <dialog> 二次确认。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { PluginMyScopePanel } from '../PluginMyScopePanel';
import type { MyPluginScopeItem } from '../../types';

const active: MyPluginScopeItem = {
  id: 'plug-a',
  manifestId: 'ext-a',
  name: 'Plugin A',
  globalStatus: 'active',
  userEnabled: true,
  effective: true,
};
const disabledGlobally: MyPluginScopeItem = {
  id: 'plug-b',
  manifestId: 'ext-b',
  name: 'Plugin B',
  globalStatus: 'disabled',
  userEnabled: true,
  effective: false,
};

describe('PluginMyScopePanel（Issue IL0WSX）', () => {
  beforeAll(() => {
    // 避免 jsdom 缺少 switch 属性导致按需 polyfill 真被加载。
    if (!('switch' in HTMLInputElement.prototype)) {
      Object.defineProperty(HTMLInputElement.prototype, 'switch', { value: true, configurable: true });
    }
    // jsdom 尚未实现 <dialog> 的 showModal/close，补最小桩以便断言调用时序。
    for (const method of ['showModal', 'close'] as const) {
      if (typeof (HTMLDialogElement.prototype as unknown as Record<string, unknown>)[method] !== 'function') {
        Object.defineProperty(HTMLDialogElement.prototype, method, {
          value: () => {},
          configurable: true,
          writable: true,
        });
      }
    }
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('全局停用的插件显示提示且开关禁用', () => {
    render(<PluginMyScopePanel lang="zh" items={[active, disabledGlobally]} onSetScope={() => {}} />);
    expect(screen.getByText('Plugin A')).toBeTruthy();
    expect(screen.getByText('Plugin B')).toBeTruthy();
    expect(screen.getByText(/管理员已停用/)).toBeTruthy();
    const switches = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(switches).toHaveLength(2);
    expect(switches[0].checked).toBe(true);
    expect(switches[1].disabled).toBe(true);
  });

  it('缺偏好行的插件开关按 effective 显示，切换调用 onSetScope', () => {
    const inherited: MyPluginScopeItem = {
      ...active,
      id: 'plug-c',
      name: 'Plugin C',
      userEnabled: null,
      effective: true,
    };
    const onSet = vi.fn();
    render(<PluginMyScopePanel lang="zh" items={[inherited]} onSetScope={onSet} />);
    const sw = screen.getByRole('checkbox') as HTMLInputElement;
    expect(sw.checked).toBe(true);
    fireEvent.click(sw);
    expect(onSet).toHaveBeenCalledWith('plug-c', false);
  });

  it('课堂进行中切换先弹确认框，确认后才调用 onSetScope', () => {
    const onSet = vi.fn();
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(() => {});
    const dialogClose = vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(() => {});
    render(<PluginMyScopePanel lang="zh" items={[active]} classroomInProgress onSetScope={onSet} />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(showModal).toHaveBeenCalled();
    expect(onSet).not.toHaveBeenCalled();
    expect(screen.getByText(/确认切换插件启用状态/)).toBeTruthy();

    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).toBeTruthy();
    Object.defineProperty(dialog, 'returnValue', { value: 'confirm', configurable: true, writable: true });
    fireEvent(dialog, new Event('close'));
    expect(onSet).toHaveBeenCalledWith('plug-a', false);
    expect(dialogClose).toBeTruthy();
  });
});
