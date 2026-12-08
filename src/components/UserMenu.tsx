import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { User, LogOut, ChevronDown } from 'lucide-react';
import { ExtensionPointRenderer } from '../plugin-host/extension-point-renderer';
import type { SessionType } from '../types/app';
import type { Language } from '../i18n';

interface UserMenuProps {
  session: SessionType;
  lang: Language;
  onLogout: () => void;
  onProfile: () => void;
}

/** 菜单宽度（`w-52` = 13rem = 208px），Portal 定位时用它把面板夹在视口内。 */
const MENU_WIDTH = 208;
/** 与触发按钮的垂直间距。 */
const MENU_GAP = 8;
/** 视口边缘最小留白。 */
const VIEWPORT_PADDING = 8;

interface MenuPosition {
  top: number;
  right: number;
  maxHeight: number;
}

/**
 * 右上角用户菜单：将原本「用户名 + 安全登出」收敛为一个圆形头像按钮，
 * 点击弹出菜单（个人资料 / 注销登录）。
 *
 * ## 为什么用 Portal + fixed（Issue IL18D4）
 *
 * 旧实现把菜单写成 `absolute z-50` 挂在头像按钮里，视觉上受两级容器夹制：
 *
 * 1. `AppHeader` 自身是 `relative z-20`（`src/components/AppHeader.tsx`），菜单的
 *    `z-50` 只在该 stacking context 里有效，**出不了 `z-20`**；
 * 2. 学生端学案页顶部栏也是 `z-20` 的 flex item（`StudentXueanView.tsx`），与
 *    `AppHeader` 同级且 DOM 更靠后 → 课中它压在头像菜单上方，菜单被切掉一截。
 *
 * 现在菜单经 `createPortal` 挂到 `document.body`、以 `fixed` 定位并按触发按钮的
 * `getBoundingClientRect()` 计算位置：既不受任何页面容器（`overflow-hidden` /
 * stacking context）夹制，也不会被课中内容顶掉。层级取 `z-[70]`：高于课中浮层
 * （`StudentInteractiveOverlay` 的 `z-40` / `z-50`）与学案顶栏（`z-20`），低于原生
 * `<dialog>`（个人资料弹窗走 top layer，无需竞争）。
 *
 * 交互与旧版一致：点击外部关闭、Escape 关闭并把焦点还给触发按钮、滚动/缩放时跟随
 * 重新定位；打开后焦点落到首个菜单项（键盘可直接操作）。
 */
export function UserMenu({ session, lang, onLogout, onProfile }: UserMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const triggerAreaRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en);

  const updatePosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const top = rect.bottom + MENU_GAP;
    setPosition({
      top,
      // 右边缘对齐触发按钮，再按视口宽度把面板夹回来（窄屏 / 侧栏折叠都不越界）
      right: Math.max(VIEWPORT_PADDING, window.innerWidth - rect.right),
      maxHeight: Math.max(120, window.innerHeight - top - VIEWPORT_PADDING),
    });
  };

  // 打开时先算位置再渲染面板，避免先出现在错误位置再跳一下
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    updatePosition();
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const onDocPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // 触发器与 Portal 面板都在判断范围内：点菜单内部不会被当成「点外部」
      if (triggerAreaRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    // capture 阶段监听滚动：菜单 fixed 挂在 body 上，任何容器滚动都会让它跑位
    const onViewportChange = () => updatePosition();

    document.addEventListener('mousedown', onDocPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      document.removeEventListener('mousedown', onDocPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open]);

  // 打开后焦点落到首个菜单项，键盘用户可直接 Tab / Enter 操作
  useEffect(() => {
    if (!open || !position) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open, position]);

  const closeMenu = () => setOpen(false);

  return (
    <div className="relative" ref={triggerAreaRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={session.name}
        className="flex items-center gap-1 rounded-full p-1 hover:bg-gray-100 transition-colors cursor-pointer"
      >
        <span className="w-9 h-9 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center shrink-0 overflow-hidden">
          {session.avatar ? (
            <img src={session.avatar} alt={session.name} className="w-full h-full object-cover" />
          ) : (
            <User size={20} />
          )}
        </span>
        <ChevronDown
          size={14}
          className={`text-gray-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && position
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              data-testid="user-menu-panel"
              aria-label={t('账号菜单', 'Account menu')}
              style={{
                position: 'fixed',
                top: position.top,
                right: position.right,
                width: MENU_WIDTH,
                maxHeight: position.maxHeight,
              }}
              className="z-[70] overflow-y-auto overflow-x-hidden rounded-xl border border-gray-200 bg-white py-1 shadow-lg"
            >
              <div className="px-4 py-2 border-b border-gray-100">
                <p className="text-sm font-semibold text-gray-800 truncate" title={session.name}>
                  {session.name}
                </p>
                <p className="text-xs text-gray-400 truncate">{session.username}</p>
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  closeMenu();
                  onProfile();
                }}
                className="w-full flex items-center gap-2 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer"
              >
                <User size={16} className="text-gray-400" />
                {t('个人资料', 'Profile')}
              </button>
              <ExtensionPointRenderer
                slot="nav.user_menu"
                slotProps={{
                  session,
                  lang,
                  closeMenu,
                }}
              />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  closeMenu();
                  onLogout();
                }}
                className="w-full flex items-center gap-2 px-4 py-2 text-sm text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
              >
                <LogOut size={16} />
                {t('注销登录', 'Sign Out')}
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
