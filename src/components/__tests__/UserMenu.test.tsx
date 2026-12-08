/**
 * UserMenu：头像菜单的身份信息与入口（个人资料 / 注销登录）。
 *
 * Issue IL18D4：菜单必须 Portal 到 body 并用 fixed 定位——课中学生端学案页顶栏是
 * `z-20` flex item，与 `AppHeader` 的 `relative z-20` 同级且 DOM 更靠后，旧实现
 * （菜单 `absolute z-50` 挂在 header 里）会被学案页切掉一截。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { UserMenu } from '../UserMenu';
import type { SessionType } from '../../types/app';

const session = {
  userId: 'u-1',
  studentId: 's-1',
  name: '吴向丰',
  username: 'wuxf',
  role: 'student',
} as unknown as SessionType;

function renderMenu(extra: Record<string, unknown> = {}) {
  const props = {
    session,
    lang: 'zh' as const,
    onLogout: vi.fn(),
    onProfile: vi.fn(),
    ...extra,
  };
  const view = render(<UserMenu {...props} />);
  return { props, ...view };
}

function openMenu() {
  fireEvent.click(screen.getByTitle('吴向丰'));
  return screen.getByTestId('user-menu-panel');
}

describe('UserMenu', () => {
  afterEach(() => {
    cleanup();
  });

  it('菜单挂到 document.body 并用 fixed 定位，脱离 AppHeader 的 z-20 层叠上下文', () => {
    renderMenu();
    const panel = openMenu();

    expect(panel.parentElement).toBe(document.body);
    expect(panel.style.position).toBe('fixed');
    expect(panel.style.width).toBe('208px');
    // 层级需高于课中浮层（z-40/z-50）与学案顶栏（z-10/20）
    expect(panel.className).toContain('z-[70]');
    // 位置按触发按钮计算：顶部在小屏/零尺寸下至少留 8px 间距
    expect(Number.parseFloat(panel.style.top)).toBeGreaterThanOrEqual(8);
    expect(Number.parseFloat(panel.style.right)).toBeGreaterThanOrEqual(8);
  });

  it('点击「个人资料」触发回合并关闭菜单', () => {
    const { props } = renderMenu();
    openMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: /个人资料/ }));

    expect(props.onProfile).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('user-menu-panel')).toBeNull();
  });

  it('Escape 关闭菜单并把焦点还给触发按钮', () => {
    renderMenu();
    const trigger = screen.getByTitle('吴向丰');
    trigger.focus();
    openMenu();

    // 打开后焦点落到首个菜单项（键盘可直接操作）
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /个人资料/ }));

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByTestId('user-menu-panel')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('点击菜单内部不关闭，点击外部才关闭', () => {
    renderMenu();
    openMenu();

    fireEvent.mouseDown(screen.getByText('wuxf'));
    expect(screen.getByTestId('user-menu-panel')).toBeTruthy();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('user-menu-panel')).toBeNull();
  });

  it('注销登录入口回调并关闭菜单', () => {
    const { props } = renderMenu();
    openMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: /注销登录/ }));

    expect(props.onLogout).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('user-menu-panel')).toBeNull();
  });

  it('英文环境显示英文菜单项', () => {
    renderMenu({ lang: 'en' });
    openMenu();

    expect(screen.getByRole('menuitem', { name: /Profile/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Sign Out/ })).toBeTruthy();
  });
});
