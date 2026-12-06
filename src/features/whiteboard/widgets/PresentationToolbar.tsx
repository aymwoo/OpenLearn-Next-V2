import React, { useEffect, useRef } from 'react';
import { BookOpen, Edit3, Loader2, Maximize2, Play, Presentation, Share2, Timer, Trash2, Upload } from 'lucide-react';

/**
 * `focusgroup="toolbar wrap"` 让整条控件条只占一个 Tab 停靠点、方向键在控件间移动。
 *
 * 该属性目前只有 Chrome 150+ 支持（Limited availability），@types/react 19.2 尚未收录，
 * 因此用类型断言把它铺进 DOM：浏览器不支持时静默忽略，漫游焦点由
 * `useToolbarRovingFocus` 兜底（不重复实现两套）。
 */
const FOCUSGROUP_ATTRS = { focusgroup: 'toolbar wrap' } as unknown as React.HTMLAttributes<HTMLDivElement>;

/**
 * 演示文稿控件条（Issue IL0QDC）。
 *
 * 组件原本在内容区顶部渲染一整条工具栏（PPT 播放 / 文档阅读 / 编辑文档 /
 * 上传课件 / 自动播放 / 同步学生全屏 / 全屏放映），占掉一行纵向空间。
 * 现在这条控件条有两种形态：
 *
 * - `titlebar`：控件被 portal 进白板标题栏的槽位，与标题栏自带的窗口按钮同处一行。
 *   宽度不够时**只留图标**（文字由 `title` 提示承担），判定用容器查询
 *   （见 `src/index.css` 的 `@container wb-presentation`），与视口宽度无关。
 * - `bar`：没有槽位时的兜底（整个浏览器全屏没有标题栏、LearningSurface 也没有），
 *   沿用改造前的整条横条外观与行为。
 *
 * 两种形态共用同一组控件与同一套语义（`role="toolbar"` + 分组 + `aria-pressed`），
 * 差别只在排版与窄宽降级。
 */
export type PresentationToolbarVariant = 'bar' | 'titlebar';

export interface PresentationToolbarProps {
  variant: PresentationToolbarVariant;
  /** 'md' | 'pdf' | 'pptx' | 'file' */
  fileType: string;
  mode: 'ppt' | 'doc' | 'edit';
  onModeChange: (mode: 'ppt' | 'doc' | 'edit') => void;
  isTeacher: boolean;
  uploading: boolean;
  fileLoaded: boolean;
  fileName: string;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onPickFile: () => void;
  onClearFile: () => void;
  onFileSelected: (event: React.ChangeEvent<HTMLInputElement>) => void;
  autoplay: boolean;
  autoplayInterval: number;
  onToggleAutoplay: () => void;
  onAutoplayIntervalChange: (seconds: number) => void;
  isFullscreenSynced: boolean;
  onToggleFullscreenSync: (next: boolean) => void;
  /** 当前身份是否允许进入放映态 */
  canEnterFullscreen: boolean;
  onEnterFullscreen: () => void;
}

/**
 * 工具栏漫游焦点（`focusgroup` 回退）。
 *
 * 原生 `focusgroup="toolbar wrap"` 目前只有 Chrome 150+ 支持（Limited availability），
 * Firefox / Safari 仍需要漫游 tabindex：整条控件条只占一个 Tab 停靠点，
 * 左右方向键在控件之间移动并循环。
 *
 * 按 modern-web-guidance 的 `toolbar` 指南实现：只在浏览器**不支持** `focusGroup` 时
 * 装回退，原生可用时绝不重复实现一套。
 */
function useToolbarRovingFocus(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (typeof HTMLElement === 'undefined') return;
    // 原生支持 focusgroup：浏览器自己管漫游焦点，不装回退
    if ('focusGroup' in HTMLElement.prototype) return;
    const container = ref.current;
    if (!container) return;

    const collect = () =>
      Array.from(container.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled])')).filter(
        (el) => el.getAttribute('aria-hidden') !== 'true' && el.tagName !== 'INPUT',
      );

    const syncTabStops = (items: HTMLElement[], active: HTMLElement | null) => {
      items.forEach((item) => {
        item.tabIndex = item === active ? 0 : -1;
      });
    };

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      const items = collect();
      if (!items.includes(target)) return;
      syncTabStops(items, target);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key;
      // 横向控件条只接管左右方向键与 Home/End，上下方向键留给页面
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
      const items = collect();
      const active = document.activeElement as HTMLElement | null;
      const index = active ? items.indexOf(active) : -1;
      if (index < 0) return;
      const rtl = getComputedStyle(container).direction === 'rtl';
      let next = index;
      if (key === 'ArrowRight') next = rtl ? index - 1 : index + 1;
      else if (key === 'ArrowLeft') next = rtl ? index + 1 : index - 1;
      else if (key === 'Home') next = 0;
      else if (key === 'End') next = items.length - 1;
      event.preventDefault();
      const target = items[(next + items.length) % items.length];
      syncTabStops(items, target);
      target.focus();
    };

    const initialItems = collect();
    syncTabStops(initialItems, initialItems[0] ?? null);

    container.addEventListener('focusin', onFocusIn);
    container.addEventListener('keydown', onKeyDown);

    // 控件条内容会随状态增减（自动播放开关多出一个间隔下拉、上传后变成「文件名 + 清除」），
    // 而 effect 只跑一次：不重新同步的话，后插入的控件会保留默认 tabIndex=0，
    // 于是一条「只占一个 Tab 停靠点」的控件条变成了多个，漫游焦点也跳不过它们。
    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        const items = collect();
        if (!items.length) return;
        const current = items.find((item) => item.contains(document.activeElement)) ?? null;
        // 已有焦点项就保住它，否则退回第一个 —— 绝不让整条控件条掉出 Tab 序列
        syncTabStops(items, current ?? items[0]);
      });
      observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    }

    return () => {
      observer?.disconnect();
      container.removeEventListener('focusin', onFocusIn);
      container.removeEventListener('keydown', onKeyDown);
    };
  }, [ref]);
}

export function PresentationToolbar({
  variant,
  fileType,
  mode,
  onModeChange,
  isTeacher,
  uploading,
  fileLoaded,
  fileName,
  fileInputRef,
  onPickFile,
  onClearFile,
  onFileSelected,
  autoplay,
  autoplayInterval,
  onToggleAutoplay,
  onAutoplayIntervalChange,
  isFullscreenSynced,
  onToggleFullscreenSync,
  canEnterFullscreen,
  onEnterFullscreen,
}: PresentationToolbarProps) {
  const toolbarRef = useRef<HTMLDivElement>(null);
  useToolbarRovingFocus(toolbarRef);

  const inTitleBar = variant === 'titlebar';
  /**
   * 标题栏形态下，文字标签由容器查询决定是否显示（窄宽只留图标）。
   * 兜底形态（整条横条）永远显示文字，与改造前一致。
   */
  const labelClass = inTitleBar ? 'presentation-control-label' : undefined;
  /** 文件名单独一个类：它需要 inline-block（truncate 依赖可约束的宽度），不能跟标签共用。 */
  const fileNameClass = inTitleBar ? 'presentation-control-file-name' : undefined;
  const modeButtonBase = 'px-2 py-1 rounded flex items-center gap-1 font-medium transition-colors cursor-pointer';
  const activeModeClass = 'bg-indigo-600 text-white shadow-sm';
  const idleModeClass = 'text-slate-600 hover:bg-slate-200';

  // ── 左组：演示模式（PPT 播放 / 文档阅读 / 编辑文档）────────────────────
  const modeGroup = (
    <div role="group" aria-label="演示模式" className="flex items-center gap-1">
      {fileType === 'md' ? (
        <>
          <button
            type="button"
            onClick={() => onModeChange('ppt')}
            aria-pressed={mode === 'ppt'}
            aria-label="PPT 播放"
            title="播放课件幻灯片 (PPT Mode)"
            className={`${modeButtonBase} ${mode === 'ppt' ? activeModeClass : idleModeClass}`}
          >
            <Play size={11} aria-hidden="true" />
            <span className={labelClass}>PPT 播放</span>
          </button>

          <button
            type="button"
            onClick={() => onModeChange('doc')}
            aria-pressed={mode === 'doc'}
            aria-label="文档阅读"
            title="以精美文档形式阅读 (Markdown Document mode)"
            className={`${modeButtonBase} ${mode === 'doc' ? activeModeClass : idleModeClass}`}
          >
            <BookOpen size={11} aria-hidden="true" />
            <span className={labelClass}>文档阅读</span>
          </button>

          <button
            type="button"
            onClick={() => onModeChange('edit')}
            aria-pressed={mode === 'edit'}
            aria-label="编辑文档"
            title="在线编辑 Markdown 内容"
            className={`${modeButtonBase} ${mode === 'edit' ? activeModeClass : idleModeClass}`}
          >
            <Edit3 size={11} aria-hidden="true" />
            <span className={labelClass}>编辑文档</span>
          </button>
        </>
      ) : (
        <div
          className="flex items-center gap-1 bg-indigo-50 border border-indigo-200/50 text-indigo-700 px-2 py-0.5 rounded text-xs font-semibold"
          // 窄宽时文字被 display:none 移出无障碍树，图标又是 aria-hidden —— 必须补 aria-label，
          // 否则屏幕阅读器在这块读不到任何信息（只剩一个空元素）。
          aria-label={`${fileType.toUpperCase()} 课件演示中`}
        >
          <Presentation size={10} aria-hidden="true" />
          <span className={labelClass}>{fileType.toUpperCase()} 课件演示中</span>
        </div>
      )}
    </div>
  );

  // ── 右组：课件与播放状态 ───────────────────────────────────────────────
  const stateGroup = (
    <div role="group" aria-label="课件与播放" className="flex items-center gap-1.5">
      {/* 教师：上传 / 清除课件 */}
      {isTeacher && (
        <div className="flex items-center gap-1.5 border-r border-slate-200 pr-3">
          {uploading ? (
            <div
              className="flex items-center gap-1 text-xs text-slate-500 font-medium"
              // 同 A1：窄宽下文字被隐藏，这里补 aria-label 让「上传中」这一状态可被朗读
              aria-label="正在上传并解析课件"
            >
              <Loader2 size={10} className="animate-spin" aria-hidden="true" />
              <span className={labelClass}>上传解析中...</span>
            </div>
          ) : fileLoaded ? (
            <div className="flex items-center gap-1.5 bg-slate-200/50 pl-2 pr-1.5 py-0.5 rounded border border-slate-300/30">
              <span
                className={`text-xs font-medium text-slate-600 max-w-[120px] truncate font-mono ${fileNameClass ?? ''}`}
                title={fileName}
              >
                {fileName}
              </span>
              <button
                type="button"
                onClick={onClearFile}
                className="p-0.5 hover:bg-slate-300 rounded text-red-500 cursor-pointer border-0 bg-transparent"
                // 窄宽下文件名被收起（见 .presentation-control-file-name），
                // 若这里仍只说「清除并切换回 Markdown」，教师就无从得知当前挂的是哪份课件。
                title={`清除并切换回 Markdown（当前：${fileName}）`}
                aria-label={`清除并切换回 Markdown（当前：${fileName}）`}
              >
                <Trash2 size={10} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onPickFile}
                className="px-2 py-1 rounded bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 flex items-center gap-1 font-semibold text-xs cursor-pointer"
                title="上传 PPTX 或 PDF 课件"
                aria-label="上传 PPTX 或 PDF 课件"
              >
                <Upload size={10} aria-hidden="true" />
                <span className={labelClass}>上传课件</span>
              </button>
              <input
                type="file"
                ref={fileInputRef}
                onChange={onFileSelected}
                accept=".pdf,.pptx"
                className="hidden"
                tabIndex={-1}
                aria-hidden="true"
              />
            </div>
          )}
        </div>
      )}

      {/* 自动播放（仅 Markdown + PPT 模式） */}
      {mode === 'ppt' && fileType === 'md' && (
        <div className="flex items-center gap-1.5">
          {inTitleBar ? (
            <button
              type="button"
              onClick={onToggleAutoplay}
              aria-pressed={autoplay}
              aria-label="开启/关闭幻灯片自动播放"
              title="开启/关闭幻灯片自动播放"
              className={`p-1 rounded flex items-center gap-1 font-semibold text-xs transition-colors border cursor-pointer ${
                autoplay
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                  : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
              }`}
            >
              <Timer size={11} aria-hidden="true" />
              {autoplay ? (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" aria-hidden="true" />
              ) : null}
              <span className={labelClass}>{autoplay ? '自动播放中' : '自动播放'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleAutoplay}
              aria-pressed={autoplay}
              aria-label="开启/关闭幻灯片自动播放"
              title="开启/关闭幻灯片自动播放"
              className={`p-1 rounded flex items-center gap-1 font-semibold text-xs transition-colors border cursor-pointer ${
                autoplay
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                  : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
              }`}
            >
              {autoplay ? (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" aria-hidden="true" />
              ) : null}
              <span>{autoplay ? '自动播放中' : '自动播放'}</span>
            </button>
          )}

          {autoplay && (
            <select
              value={autoplayInterval}
              onChange={(e) => onAutoplayIntervalChange(Number(e.target.value))}
              aria-label="自动播放间隔"
              className="bg-white border border-slate-200 rounded px-1 text-xs py-0.5 text-slate-700 font-medium"
            >
              <option value={2}>2秒</option>
              <option value={4}>4秒</option>
              <option value={6}>6秒</option>
              <option value={10}>10秒</option>
            </select>
          )}
        </div>
      )}

      {/* 同步学生全屏 */}
      {isTeacher && mode === 'ppt' && (
        <div className="flex items-center gap-1.5">
          {inTitleBar ? (
            <button
              type="button"
              onClick={() => onToggleFullscreenSync(!isFullscreenSynced)}
              aria-pressed={isFullscreenSynced}
              aria-label="同步学生全屏"
              title="同步学生全屏"
              className={`p-1 rounded flex items-center gap-1 font-semibold text-xs transition-colors border cursor-pointer ${
                isFullscreenSynced
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                  : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
              }`}
            >
              <Share2 size={11} aria-hidden="true" />
              <span className={labelClass}>同步学生全屏</span>
            </button>
          ) : (
            <label className="flex items-center gap-1 text-xs text-slate-500 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={isFullscreenSynced}
                onChange={(e) => onToggleFullscreenSync(e.target.checked)}
                className="rounded border-slate-300 text-indigo-650 focus:ring-0 focus:ring-offset-0 cursor-pointer"
              />
              <span>同步学生全屏</span>
            </label>
          )}
        </div>
      )}

      {/* 全屏放映 */}
      {mode === 'ppt' && canEnterFullscreen && (
        <button
          type="button"
          onClick={onEnterFullscreen}
          className="p-1 rounded-lg text-slate-655 hover:bg-slate-200 border border-slate-200 bg-white transition-colors cursor-pointer"
          title="全屏放映"
          aria-label="全屏放映"
        >
          <Maximize2 size={11} aria-hidden="true" />
        </button>
      )}
    </div>
  );

  if (inTitleBar) {
    return (
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="演示文稿控件"
        data-presentation-toolbar="true"
        {...FOCUSGROUP_ATTRS}
        // min-w-0 + 允许收缩 + 宽度封顶 + overflow-hidden：卡片被拖得很窄时
        // （handleResizeMove 允许最小 150px），控件条只裁自己，绝不去挤标题栏右侧的
        // 窗口按钮 —— 那些按钮被 card 的 overflow-hidden 切掉后就再也点不到了。
        className="flex items-center gap-1 min-w-0 shrink overflow-hidden select-none"
      >
        {modeGroup}
        <span role="separator" aria-orientation="vertical" className="w-px h-4 bg-slate-200 mx-0.5" />
        {stateGroup}
      </div>
    );
  }

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="演示文稿控件"
      data-presentation-toolbar="true"
      {...FOCUSGROUP_ATTRS}
      className="flex items-center justify-between px-3 py-1.5 bg-slate-100 border-b border-slate-200 shrink-0 select-none relative z-10"
    >
      {modeGroup}
      {stateGroup}
    </div>
  );
}

export default PresentationToolbar;
