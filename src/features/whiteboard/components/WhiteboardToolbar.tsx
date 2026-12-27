import React, { useState, useRef, useEffect, useCallback, useId } from 'react';
import { createPortal } from 'react-dom';
import { supportsNativePopover, supportsCssAnchorPositioning } from '../utils/modern-web-utils';
import {
  MousePointer2,
  Puzzle,
  Square,
  Circle as CircleIcon,
  PenTool,
  Type,
  Eraser,
  Loader2,
  Presentation,
  Terminal,
  Activity,
  Globe,
  Trash2,
  Highlighter,
  Wand2,
  UserCheck,
  Grid,
  LayoutGrid,
  RotateCcw,
  Undo2,
  ChevronDown,
} from 'lucide-react';
import { v7 as uuidv7 } from 'uuid';
import { frontendEventBus } from '../../../services/event-bus';
import { ExtensionPointRenderer } from '../../../plugin-host/extension-point-renderer';
import { useClassroomToolbarVisibility } from '../../classroom/classroomToolbarVisibility';

export interface WhiteboardToolbarProps {
  tool: 'cursor' | 'rect' | 'circle' | 'pen' | 'text' | 'presentation' | 'highlighter';
  setTool: (tool: 'cursor' | 'rect' | 'circle' | 'pen' | 'text' | 'presentation' | 'highlighter') => void;
  setSelectedShapeId: (id: string | null) => void;
  highlighterColor: string;
  setHighlighterColor: (col: string) => void;
  /**
   * 新增元素。`options.elementId` 让调用方自带 id（IKZ57Y），返回值允许是新建
   * 元素的 id；未实现时以 `options.elementId` 为准。
   */
  onElementAdd: (type: string, data: any, options?: { elementId?: string }) => Promise<string | void>;
  currentPage: number;
  /** 当前页的稳定 id：随元素落库为 pageId，删页/移页后不因全局下标错位而串页（IKW19P ④） */
  currentPageId?: string | null;
  activeSegmentId?: string | null;
  lessonId: string;
  safeElements: any[];
  selectedShapeId: string | null;
  showGrid: boolean;
  setShowGrid: React.Dispatch<React.SetStateAction<boolean>>;
  /** 自动平铺模式（i3 式 BSP 镶嵌布局）是否开启 */
  autoTileEnabled?: boolean;
  /** 切换自动平铺 / 自由布局 */
  onToggleAutoTile?: () => void;
  /** 只读态（他人课程预览、学生端）下不提供布局改写入口 */
  readOnly?: boolean;
  userRole?: 'teacher' | 'student';
  /** 是否显示清空 / 重置等破坏性入口；学生演示时关闭。 */
  canManageBoard?: boolean;
  isSyncing: boolean;
  setIsSyncing: (syncing: boolean) => void;
  handleClearBoard: () => void | Promise<void>;
  handleResetBoard: () => void | Promise<void>;
  handleElementDelete: (id: string) => void | Promise<void>;
  setDialog: (dialog: any) => void;
  setDialogInput: (input: string) => void;
  onRefresh?: () => void;
  /** 清单声明的课堂插件工具（原底部「互动工具」面板数据源，现移至工具栏插件区） */
  classroomTools?: any[];
  /** 执行一个插件工具（下发 commandType） */
  onExecuteTool?: (tool: any) => void | Promise<void>;
  /** 撤销最近一次删除 / 移动（IKZ57Y）。 */
  onUndo?: () => void | Promise<void>;
  /** 是否存在可撤销的操作。 */
  canUndo?: boolean;
  /** 宿主注入的工具栏附加内容（如课堂倒计时），渲染在右侧控制区最前。 */
  toolbarExtras?: React.ReactNode;
  /** 主题声明的停靠位置：顶栏 / 左侧纵向轨道 / 画布内悬浮 */
  position?: 'top' | 'left' | 'floating';
  /** 左侧停靠时改为纵排，其余位置保持横排 */
  orientation?: 'horizontal' | 'vertical';
}

type AnchorStyle = React.CSSProperties & {
  anchorName?: string;
  positionAnchor?: string;
};

/**
 * 工具栏二级分组弹出层（Issue IL67I4）。
 *
 * 优先用原生 Popover + CSS Anchor Positioning（`wb-anchored-popover` 已含
 * `position-area` 与 `position-try-fallbacks` 的边界翻转），不支持时降级为
 * portal + fixed 手动定位 —— 与顶栏「更多」菜单同一套降级策略。
 *
 * 无障碍口径：这是「按钮触发一个按钮组」的 disclosure 模式，不用
 * `role="menu"` / `aria-haspopup`（没有实现方向键导航就不该承诺 menu 语义）。
 */
function ToolbarMenu({
  label,
  title,
  icon,
  children,
  active = false,
  badge,
  width = 'w-56',
}: {
  label?: string;
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  active?: boolean;
  badge?: number;
  width?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const anchorName = `--wb-menu-anchor-${uid}`;
  const popoverId = `wb-menu-popover-${uid}`;
  const native = supportsNativePopover() && supportsCssAnchorPositioning();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    const el = popoverRef.current;
    if (!native || !el) return;
    const handleToggle = (e: Event) => {
      const toggleEvent = e as Event & { newState?: string };
      setOpen(toggleEvent.newState === 'open');
    };
    el.addEventListener('toggle', handleToggle);
    return () => el.removeEventListener('toggle', handleToggle);
  }, [native]);

  const openMenu = useCallback(() => {
    if (native) return;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      setPos({
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 300)),
      });
    }
    setOpen((v) => !v);
  }, [native]);

  useEffect(() => {
    if (native || !open) return;
    const onScrollOrResize = () => setOpen(false);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open, native]);

  // 注意：浮层本体**不能**带 Tailwind 的 `flex` / `block` / `grid` 等 display 工具类。
  // 作者级 `display:flex` 会盖掉浏览器对 `[popover]:not(:popover-open)` 的 `display:none`，
  // 收起状态下浮层仍以 fixed 定位占位并拦截点击（症状：菜单内容隐形地悬在工具栏上）。
  // 布局一律放在内层容器里。
  const panelShellClass = `${width} max-h-[70vh] overflow-y-auto bg-surface border border-theme rounded-xl shadow-xl p-2 font-sans text-main`;
  const panelInnerClass = 'flex flex-col gap-0.5';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        popoverTarget={native ? popoverId : undefined}
        onClick={openMenu}
        style={native ? ({ anchorName } as AnchorStyle) : undefined}
        aria-expanded={open}
        aria-controls={native ? popoverId : undefined}
        title={title}
        aria-label={title}
        className={`relative inline-flex h-7 items-center gap-1 rounded-lg px-1.5 transition-all cursor-pointer shrink-0 ${
          open || active ? 'bg-primary-theme text-white shadow-2xs' : 'text-muted hover:bg-surface hover:text-main'
        }`}
      >
        {icon}
        {label ? <span className="text-xs font-semibold">{label}</span> : null}
        <ChevronDown size={10} aria-hidden="true" />
        {typeof badge === 'number' && badge > 0 ? (
          <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-primary-theme text-white text-[9px] font-bold flex items-center justify-center leading-none">
            {badge}
          </span>
        ) : null}
      </button>
      {native ? (
        <div
          id={popoverId}
          ref={popoverRef}
          popover="auto"
          className={`wb-anchored-popover ${panelShellClass}`}
          style={{ positionAnchor: anchorName } as AnchorStyle}
        >
          <div className={panelInnerClass}>{children}</div>
        </div>
      ) : open && pos ? (
        createPortal(
          <>
            <div className="fixed inset-0 z-[9998]" onPointerDown={() => setOpen(false)} />
            <div className={`fixed z-[9999] ${panelShellClass}`} style={{ top: pos.top, left: pos.left }}>
              <div className={panelInnerClass}>{children}</div>
            </div>
          </>,
          document.body,
        )
      ) : null}
    </>
  );
}

/** 二级分组里的行内条目：带文字标签，避免纯图标靠 tooltip 识别。 */
function ToolbarMenuItem({
  icon,
  label,
  onClick,
  tone = 'default',
  title,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  tone?: 'default' | 'danger';
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title || label}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-semibold transition-colors cursor-pointer ${
        tone === 'danger' ? 'text-rose-600 hover:bg-rose-500/10' : 'text-main hover:bg-surface-secondary'
      }`}
    >
      <span className="shrink-0" aria-hidden="true">
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

const menuSectionTitleClass = 'px-2 pt-1.5 pb-0.5 text-2xs font-black uppercase tracking-wider text-muted';

export const WhiteboardToolbar: React.FC<WhiteboardToolbarProps> = ({
  tool,
  setTool,
  setSelectedShapeId,
  highlighterColor,
  setHighlighterColor,
  onElementAdd,
  currentPage,
  currentPageId,
  activeSegmentId,
  lessonId,
  safeElements,
  selectedShapeId,
  showGrid,
  setShowGrid,
  autoTileEnabled = false,
  onToggleAutoTile,
  readOnly = false,
  userRole = 'teacher',
  canManageBoard = true,
  isSyncing,
  setIsSyncing,
  handleClearBoard,
  handleResetBoard,
  handleElementDelete,
  setDialog,
  setDialogInput,
  onRefresh,
  classroomTools = [],
  onExecuteTool,
  onUndo,
  canUndo = false,
  toolbarExtras,
  position = 'top',
  orientation = 'horizontal',
}) => {
  // 专业档保留原有平铺布局；极简/标准档把插入类与画布布局类收进二级分组。
  const { preset, pinnedPlugins } = useClassroomToolbarVisibility();
  const flatLayout = preset === 'pro';

  const insertElement = useCallback(
    async (type: string, data: Record<string, unknown>) => {
      setIsSyncing(true);
      try {
        await onElementAdd(type, {
          ...data,
          page: currentPage,
          pageId: currentPageId,
          segmentId: activeSegmentId,
        });
        frontendEventBus.publish({
          id: uuidv7(),
          type: 'whiteboard.element_updated',
          source: 'whiteboard',
          payload: { lessonId },
          timestamp: Date.now(),
          correlationId: lessonId,
        });
      } finally {
        setIsSyncing(false);
      }
    },
    [activeSegmentId, currentPage, currentPageId, lessonId, onElementAdd, setIsSyncing],
  );

  const addPresentation = () => {
    setDialogInput('# Title Slide\n---\n## Slide 2');
    setDialog({
      type: 'prompt',
      title: '添加演示文稿',
      message: '请输入演示文稿的 Markdown 内容 (使用 --- 拆分新幻灯片):',
      placeholder: '# Title Slide\n---\n## Slide 2',
      onConfirm: async (inputValue: string) => {
        const md = inputValue || '# Title Slide\n---\n## Slide 2';
        try {
          await insertElement('presentation', {
            markdown: md,
            x: 50,
            y: 50,
            width: 600,
            height: 400,
            slideX: 0,
            slideY: 0,
          });
        } finally {
          setDialog(null);
        }
      },
    });
  };

  const addCodeSandbox = () =>
    void insertElement('code-sandbox', {
      code: "console.log('Hello Sandbox!');",
      x: 100,
      y: 100,
    });

  const addMathGraph = () =>
    void insertElement('math-graph', {
      equation: 'Math.sin(x)',
      x: 100,
      y: 150,
    });

  const addCourseware = () =>
    void insertElement('html-applet', {
      code: `<!-- Interactive Web Courseware -->\n<div style='padding:20px; text-align:center;'>\n  <h2>Interactive Web Courseware</h2>\n  <p>可在右侧属性栏中选择本地 ZIP/HTML 部署包。</p>\n</div>`,
      x: 100,
      y: 150,
    });

  const addRollCall = () =>
    void insertElement('rollcall', {
      title: '随机点名助手',
      x: 120,
      y: 120,
    });

  const askAiTutor = async () => {
    setIsSyncing(true);
    try {
      const res = await fetch(`/api/lessons/${lessonId}/ai-tutor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          elements: safeElements.map((e) => ({ type: e.type, data: JSON.parse(e.data) })),
        }),
      });
      if (res.ok) {
        frontendEventBus.publish({
          id: uuidv7(),
          type: 'whiteboard.element_updated',
          source: 'whiteboard',
          payload: { lessonId },
          timestamp: Date.now(),
          correlationId: lessonId,
        });
        if (onRefresh) onRefresh();
      } else {
        setDialog({
          type: 'alert',
          title: 'AI 辅导提示',
          message: '无法获取 AI 授课助手的帮助，请稍后再试。',
          onConfirm: () => setDialog(null),
        });
      }
    } finally {
      setIsSyncing(false);
    }
  };

  const isVertical = orientation === 'vertical';
  const rootClass = isVertical
    ? 'flex flex-col items-stretch gap-1 p-1 bg-surface/95 backdrop-blur-md border-r border-theme/80 shrink-0 font-sans select-none text-main max-h-full w-fit min-w-[52px] max-w-[240px] overflow-y-auto no-scrollbar'
    : position === 'floating'
      ? 'absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center justify-between gap-1.5 px-2 py-1 bg-surface/95 backdrop-blur-md border border-theme/80 rounded-full shadow-lg shrink-0 font-sans select-none text-main min-h-[38px] max-w-[calc(100%-1.5rem)] overflow-x-auto no-scrollbar'
      : 'flex items-center justify-between gap-1.5 px-2 py-1 bg-surface/95 backdrop-blur-md border-b border-theme/80 shrink-0 font-sans select-none text-main min-h-[38px] overflow-x-auto no-scrollbar';
  const mainGroupClass = isVertical
    ? 'flex flex-col items-center gap-1.5 min-w-0 w-full'
    : 'flex items-center gap-1.5 min-w-0';
  const capsuleClass = isVertical
    ? 'flex flex-col items-center gap-0.5 bg-surface-secondary/70 p-0.5 rounded-xl border border-theme/60 shrink-0 w-full'
    : 'flex items-center gap-0.5 bg-surface-secondary/70 p-0.5 rounded-xl border border-theme/60 shrink-0';
  const dividerClass = isVertical ? 'h-px w-3.5 bg-border-theme/60 my-0.5' : 'w-px h-3.5 bg-border-theme/60 mx-0.5';
  const rightGroupClass = isVertical
    ? 'flex flex-col items-center gap-1 shrink-0 mt-1 w-full'
    : 'flex items-center gap-1 shrink-0 ml-auto';

  const toolButtonClass = (isActive: boolean, extra = '') =>
    `w-7 h-7 flex items-center justify-center rounded-lg transition-all cursor-pointer ${extra} ${
      isActive ? 'bg-primary-theme text-white shadow-2xs' : 'text-muted hover:bg-surface hover:text-main'
    }`;

  const insertGroupNode = (
    <>
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:presentation" placement="before" />
      <ToolbarMenuItem
        icon={<Presentation size={13} />}
        label="插入演示幻灯片"
        title="插入演示幻灯片 (Presentation)"
        onClick={addPresentation}
      />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:presentation" placement="after" />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:code-sandbox" placement="before" />
      <ToolbarMenuItem
        icon={<Terminal size={13} />}
        label="插入代码沙箱"
        title="插入代码沙箱 (Code Sandbox)"
        onClick={addCodeSandbox}
      />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:code-sandbox" placement="after" />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:math-graph" placement="before" />
      <ToolbarMenuItem
        icon={<Activity size={13} />}
        label="插入数学函数图"
        title="插入数学函数图表 (Math Graph)"
        onClick={addMathGraph}
      />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:math-graph" placement="after" />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:courseware" placement="before" />
      <ToolbarMenuItem
        icon={<Globe size={13} />}
        label="插入交互网页课件"
        title="插入交互网页课件 (Interactive Courseware)"
        onClick={addCourseware}
      />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:courseware" placement="after" />
      <div className="my-1 h-px bg-theme" />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:rollcall" placement="before" />
      <ToolbarMenuItem
        icon={<UserCheck size={13} />}
        label="插入随机点名组件"
        title="插入随机点名组件 (Roll Call)"
        onClick={addRollCall}
      />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:rollcall" placement="after" />
    </>
  );

  const canvasGroupNode = (
    <>
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:grid" placement="before" />
      <ToolbarMenuItem
        icon={<Grid size={13} />}
        label={showGrid ? '关闭网格背景' : '开启网格背景'}
        title={showGrid ? '关闭网格背景' : '开启网格背景'}
        onClick={() => setShowGrid((g) => !g)}
      />
      <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:grid" placement="after" />
      {!readOnly && onToggleAutoTile ? (
        <ToolbarMenuItem
          icon={<LayoutGrid size={13} />}
          label={autoTileEnabled ? '关闭自动平铺，恢复自由布局' : '开启自动平铺（i3 式镶嵌布局）'}
          title={autoTileEnabled ? '关闭自动平铺，恢复自由布局' : '开启自动平铺（i3 式镶嵌布局）'}
          onClick={onToggleAutoTile}
        />
      ) : null}
      {canManageBoard ? (
        <>
          <div className="my-1 h-px bg-theme" />
          <span className={menuSectionTitleClass}>破坏性操作（需确认）</span>
          {userRole !== 'student' ? (
            <ToolbarMenuItem
              icon={<Eraser size={13} />}
              label="清空白板"
              title="清空白板 (Clear Board)"
              tone="danger"
              onClick={() => void handleClearBoard()}
            />
          ) : (
            <ToolbarMenuItem
              icon={<RotateCcw size={13} />}
              label="重置白板"
              title="重置白板 (Reset Board)"
              tone="danger"
              onClick={() => void handleResetBoard()}
            />
          )}
        </>
      ) : null}
    </>
  );

  const pluginToolsNode =
    classroomTools.length > 0 ? (
      classroomTools.map((item) => (
        <button
          key={`${item.pluginId}/${item.id}`}
          onClick={() => void onExecuteTool?.(item)}
          disabled={!lessonId}
          title={item.description}
          className="w-full flex items-start gap-2.5 px-2 py-2 rounded-lg hover:bg-surface-secondary text-left transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <span className="p-1.5 rounded-lg bg-primary-theme/10 text-primary-theme border border-primary-theme/20 shrink-0">
            <Puzzle size={13} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-bold text-main truncate">{item.name}</span>
            <span className="block text-2xs text-muted truncate mt-0.5">{item.description || item.name}</span>
          </span>
        </button>
      ))
    ) : (
      <div className="px-2 py-3 text-xs text-muted italic text-center">暂无可用的互动工具。请在应用商店启用插件。</div>
    );

  return (
    <div className={rootClass} data-wb-toolbar-position={position} data-wb-toolbar-orientation={orientation}>
      {/* 左侧及中间主要工具集合 */}
      <div className={mainGroupClass}>
        {/* 核心画笔与几何文字工具胶囊：精简与平铺两种布局都常驻 */}
        <div className={capsuleClass}>
          <button
            onClick={() => {
              setTool('cursor');
              setSelectedShapeId(null);
            }}
            className={toolButtonClass(tool === 'cursor')}
            title="选择工具 (Pointer / Selector)"
          >
            <MousePointer2 size={14} />
          </button>

          <div className={dividerClass} />

          <button onClick={() => setTool('pen')} className={toolButtonClass(tool === 'pen')} title="画笔工具 (Pen)">
            <PenTool size={14} />
          </button>

          <button
            onClick={() => setTool('highlighter')}
            className={`w-7 h-7 flex items-center justify-center rounded-lg transition-all cursor-pointer ${
              tool === 'highlighter'
                ? 'bg-amber-500 text-white shadow-2xs'
                : 'text-muted hover:bg-surface hover:text-main'
            }`}
            title="荧光高亮笔 (Highlighter)"
          >
            <Highlighter size={14} />
          </button>
          {tool === 'highlighter' && (
            <div className="flex items-center gap-1 bg-surface px-1 py-0.5 rounded-lg border border-theme animate-in zoom-in-95 duration-150">
              {[
                { hex: '#facc15', label: 'Yellow' },
                { hex: '#4ade80', label: 'Green' },
                { hex: '#f472b6', label: 'Pink' },
                { hex: '#60a5fa', label: 'Blue' },
              ].map((col) => (
                <button
                  key={col.hex}
                  onClick={() => setHighlighterColor(col.hex)}
                  className={`w-3 h-3 rounded-full border transition-all ${
                    highlighterColor === col.hex
                      ? 'ring-2 ring-primary-theme scale-110 border-white'
                      : 'border-transparent'
                  }`}
                  style={{ backgroundColor: col.hex }}
                  title={col.label}
                />
              ))}
            </div>
          )}

          <div className={dividerClass} />

          <button
            onClick={() => setTool('rect')}
            className={toolButtonClass(tool === 'rect')}
            title="矩形工具 (Rectangle)"
          >
            <Square size={14} />
          </button>
          <button
            onClick={() => setTool('circle')}
            className={toolButtonClass(tool === 'circle')}
            title="圆形工具 (Circle)"
          >
            <CircleIcon size={14} />
          </button>
          <button onClick={() => setTool('text')} className={toolButtonClass(tool === 'text')} title="文本工具 (Text)">
            <Type size={14} />
          </button>
        </div>

        {flatLayout ? (
          <>
            {/* 平铺布局（专业档）：保留逐项入口 */}
            <div className={capsuleClass}>
              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:presentation" placement="before" />
              <button
                onClick={addPresentation}
                className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-main transition-all cursor-pointer"
                title="插入演示幻灯片 (Presentation)"
              >
                <Presentation size={14} />
              </button>
              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:presentation" placement="after" />

              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:code-sandbox" placement="before" />
              <button
                onClick={addCodeSandbox}
                className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-main transition-all cursor-pointer"
                title="插入代码沙箱 (Code Sandbox)"
              >
                <Terminal size={14} />
              </button>
              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:code-sandbox" placement="after" />

              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:math-graph" placement="before" />
              <button
                onClick={addMathGraph}
                className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-main transition-all cursor-pointer"
                title="插入数学函数图表 (Math Graph)"
              >
                <Activity size={14} />
              </button>
              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:math-graph" placement="after" />

              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:courseware" placement="before" />
              <button
                onClick={addCourseware}
                className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-main transition-all cursor-pointer"
                title="插入交互网页课件 (Interactive Courseware)"
              >
                <Globe size={14} />
              </button>
              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:courseware" placement="after" />

              <div className={dividerClass} />

              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:rollcall" placement="before" />
              <button
                onClick={addRollCall}
                className="w-7 h-7 flex items-center justify-center rounded-lg text-primary-theme hover:bg-primary-theme-light transition-all cursor-pointer"
                title="插入随机点名组件 (Roll Call)"
              >
                <UserCheck size={14} />
              </button>
              <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:rollcall" placement="after" />
            </div>

            {/* 课堂插件槽位（平铺） */}
            <ExtensionPointRenderer slot="classroom.tool" />

            {/* 清单声明的课堂插件工具：平铺布局同样保留下拉入口，避免专业档丢失插件工具 */}
            {classroomTools.length > 0 ? (
              <div className={capsuleClass}>
                <ToolbarMenu
                  title="互动工具 (插件扩展)"
                  icon={<Puzzle size={14} />}
                  badge={classroomTools.length}
                  width="w-80"
                  active
                >
                  <div className="px-2 py-1.5 text-2xs font-black uppercase tracking-wider text-muted flex items-center gap-1.5">
                    <Puzzle size={11} className="text-primary-theme" />
                    {`互动工具 · ${classroomTools.length} 个插件`}
                  </div>
                  {pluginToolsNode}
                </ToolbarMenu>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {/* 精简布局：插入类与插件工具各收敛为一个二级分组 */}
            <ToolbarMenu label="插入" title="插入教学组件" icon={<Presentation size={14} />} width="w-56">
              {insertGroupNode}
            </ToolbarMenu>

            <div className={capsuleClass}>
              <ToolbarMenu
                title="互动工具 (插件扩展)"
                icon={<Puzzle size={14} />}
                badge={classroomTools.length}
                width="w-80"
                active={classroomTools.length > 0}
              >
                <div className="px-2 py-1.5 text-2xs font-black uppercase tracking-wider text-muted flex items-center gap-1.5">
                  <Puzzle size={11} className="text-primary-theme" />
                  {classroomTools.length > 0 ? `互动工具 · ${classroomTools.length} 个插件` : '互动工具'}
                </div>
                {pluginToolsNode}
                <div className="my-1 h-px bg-theme" />
                <span className={menuSectionTitleClass}>插件扩展</span>
                <ExtensionPointRenderer slot="classroom.tool" excludeExtensionIds={pinnedPlugins} />
              </ToolbarMenu>
              {pinnedPlugins.length > 0 ? (
                <div className="flex items-center gap-0.5" data-testid="wb-pinned-plugin-tools">
                  <ExtensionPointRenderer slot="classroom.tool" includeExtensionIds={pinnedPlugins} />
                </div>
              ) : null}
            </div>
          </>
        )}

        <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:ai-tutor" placement="before" />
        <button
          onClick={() => void askAiTutor()}
          className="w-7 h-7 flex items-center justify-center rounded-lg text-purple-600 hover:bg-purple-500/10 transition-all cursor-pointer shrink-0"
          title="请求 AI 助教建议 (Ask AI Tutor)"
        >
          <Wand2 size={14} />
        </button>
        <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:ai-tutor" placement="after" />
      </div>

      {/* 右侧画布控制与状态 */}
      <div className={rightGroupClass}>
        {toolbarExtras}
        {flatLayout ? (
          <>
            <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:grid" placement="before" />
            <button
              onClick={() => setShowGrid((g) => !g)}
              className={`w-7 h-7 flex items-center justify-center rounded-lg transition-all cursor-pointer ${
                showGrid
                  ? 'text-primary-theme bg-primary-theme-light'
                  : 'text-muted hover:bg-surface-secondary hover:text-main'
              }`}
              title={showGrid ? '关闭网格背景' : '开启网格背景'}
              aria-label={showGrid ? '关闭网格背景' : '开启网格背景'}
            >
              <Grid size={14} aria-hidden="true" />
            </button>
            <ExtensionPointRenderer slot="anchor:whiteboard-toolbar:grid" placement="after" />

            {!readOnly && onToggleAutoTile && (
              <>
                <div
                  className={
                    isVertical
                      ? 'h-px w-4 border-t border-theme my-1 shrink-0'
                      : 'w-px h-4 border-l border-theme mx-1.5 shrink-0'
                  }
                  role="separator"
                  aria-orientation={isVertical ? 'horizontal' : 'vertical'}
                />
                <button
                  onClick={onToggleAutoTile}
                  className={`w-7 h-7 flex items-center justify-center rounded-lg transition-all cursor-pointer ${
                    autoTileEnabled
                      ? 'text-primary-theme bg-primary-theme-light'
                      : 'text-muted hover:bg-surface-secondary hover:text-main'
                  }`}
                  title={autoTileEnabled ? '关闭自动平铺，恢复自由布局' : '开启自动平铺（i3 式镶嵌布局）'}
                  aria-label={autoTileEnabled ? '关闭自动平铺，恢复自由布局' : '开启自动平铺（i3 式镶嵌布局）'}
                >
                  <LayoutGrid size={14} aria-hidden="true" />
                </button>
                {autoTileEnabled && (
                  <span
                    className="text-2xs font-semibold text-primary-theme whitespace-nowrap"
                    title="当前为自动平铺模式，新组件会自动落入下一个格子"
                  >
                    平铺中
                  </span>
                )}
              </>
            )}

            {canManageBoard ? (
              userRole !== 'student' ? (
                <button
                  onClick={handleClearBoard}
                  className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:text-rose-500 hover:bg-rose-500/10 transition-all cursor-pointer"
                  title="清空白板 (Clear Board)"
                >
                  <Eraser size={14} />
                </button>
              ) : (
                <button
                  onClick={handleResetBoard}
                  className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:text-amber-500 hover:bg-amber-500/10 transition-all cursor-pointer"
                  title="重置白板 (Reset Board)"
                >
                  <RotateCcw size={14} />
                </button>
              )
            ) : null}
          </>
        ) : (
          <ToolbarMenu
            label="画布"
            title="画布布局与清空"
            icon={<LayoutGrid size={14} />}
            width="w-56"
            active={showGrid || autoTileEnabled}
          >
            {canvasGroupNode}
          </ToolbarMenu>
        )}

        {selectedShapeId && (
          <button
            onClick={() => {
              handleElementDelete(selectedShapeId);
              setSelectedShapeId(null);
            }}
            className="px-2 py-0.5 rounded-lg text-rose-500 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-xs font-semibold flex items-center gap-1 transition-all cursor-pointer shadow-2xs"
            title="删除选中图形"
          >
            <Trash2 size={12} />
            <span className="hidden sm:inline">删除</span>
          </button>
        )}

        {/* 撤销入口（IKZ57Y）：删除 / 移动都可一次撤销，入口常驻才能被发现。 */}
        {onUndo && canUndo && (
          <button
            onClick={() => void onUndo()}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-muted hover:bg-surface-secondary hover:text-main transition-all cursor-pointer"
            title="撤销 (Ctrl+Z)"
            aria-label="撤销"
          >
            <Undo2 size={14} />
          </button>
        )}

        {isSyncing && <Loader2 size={13} className="text-primary-theme animate-spin ml-0.5" />}
      </div>
    </div>
  );
};
