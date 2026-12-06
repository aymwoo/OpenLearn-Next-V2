import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

/**
 * 标题栏动作槽位（Issue IL0QDC）。
 *
 * 演示文稿组件的操作控件（PPT 播放 / 文档阅读 / 编辑文档 / 上传课件 / 自动播放 /
 * 同步学生全屏 / 全屏放映）原本是内容区顶部**独立的一条工具栏**，白白占掉一整行
 * 纵向空间。现在改为「宿主在标题栏里预留一个容器，组件把自己的控件 portal 进去」，
 * 与标题栏自带的属性 / 最小化 / 最大化 等按钮同处一行。
 *
 * ## 为什么是「宿主给容器 + 内容 portal 进去」
 *
 * - 控件状态（mode / autoplay / uploading / isFullscreenSynced）全在组件内部。
 *   提到宿主会让第二个调用方（LearningSurface 的 `PresentationRenderer`）跟着改，
 *   也会动到该文件最敏感的地方 —— 回调引用稳定性（Issue #381 / IKYMW8）。
 * - 仓库里已有同构先例：分页条就是「宿主给容器、内容 portal 进去、没有容器就兜底」
 *   （`src/features/whiteboard/page-bar-portal.tsx`）。
 *
 * ## 槽位可能不存在
 *
 * 「整个浏览器全屏」没有标题栏（沉浸），LearningSurface 也没有标题栏。此时调用方
 * 走**内联兜底**：控件仍旧排在内容区顶部，行为与改造前完全一致。
 *
 * ## 嵌套 provider 的组合规则
 *
 * 白板全屏 / 铺满白板时，组件既在画布上有一份（带标题栏），又在全屏覆盖层里有一份
 * （覆盖层自带标题栏，组件内标题栏被隐藏）。因此 provider 允许嵌套：
 * `生效槽位 = 本层自己的槽位 ?? 外层继承的槽位`。
 * - 画布那一份：自己的槽位存在 → 用自己的。
 * - 覆盖层那一份：自己的标题栏被隐藏 → 自己的槽位为空 → 继承覆盖层的槽位。
 */
const HeaderSlotRegisterContext = createContext<((node: HTMLElement | null) => void) | null>(null);
const HeaderSlotTargetContext = createContext<HTMLElement | null>(null);

/**
 * 提供一个标题栏槽位。
 *
 * @param children 子树内既可以放 `<WidgetHeaderSlot />`（声明槽位容器），
 *                 也可以放需要往槽位里塞内容的组件（如演示文稿包装组件）。
 */
export function WidgetHeaderSlotProvider({ children }: { children: React.ReactNode }) {
  // 外层（可能是全屏覆盖层）提供的槽位
  const inherited = useContext(HeaderSlotTargetContext);
  // 本层声明的槽位
  const [own, setOwn] = useState<HTMLElement | null>(null);

  // 身份必须稳定：槽位组件用 ref 回调注册 DOM 节点，回调身份一变就会
  // 「卸载 → 重新挂载 → setState → 再渲染」的循环。
  const register = useCallback((node: HTMLElement | null) => {
    setOwn((prev) => (prev === node ? prev : node));
  }, []);

  const target = own ?? inherited;
  const value = useMemo(() => target, [target]);

  return (
    <HeaderSlotRegisterContext.Provider value={register}>
      <HeaderSlotTargetContext.Provider value={value}>{children}</HeaderSlotTargetContext.Provider>
    </HeaderSlotRegisterContext.Provider>
  );
}

/**
 * 在标题栏里预留一个槽位容器。内容组件通过 portal 把控件放进这个节点。
 *
 * 必须放在 `<WidgetHeaderSlotProvider>` 内 —— 它向**最近的一层** provider 注册。
 */
export function WidgetHeaderSlot({ className }: { className?: string }) {
  const register = useContext(HeaderSlotRegisterContext);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      register?.(node);
    },
    [register],
  );

  return (
    <div ref={ref} data-testid="widget-header-slot" className={className ?? 'flex items-center gap-1 min-w-0 shrink'} />
  );
}

/**
 * 读取当前生效的标题栏槽位节点。
 *
 * @returns 槽位 DOM 节点；没有可用槽位时为 `null`（调用方走内联兜底）。
 */
export function useWidgetHeaderSlotTarget(): HTMLElement | null {
  return useContext(HeaderSlotTargetContext);
}
