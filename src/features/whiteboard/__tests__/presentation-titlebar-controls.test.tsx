import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { RevealPresentationWrapper } from '../widgets/RevealPresentationWrapper';
import { WidgetHeaderSlot, WidgetHeaderSlotProvider } from '../widgets/widget-header-slot';
import { FullscreenOverlay } from '../fullscreen/FullscreenRendererRegistry';

/**
 * 回归：Issue IL0QDC —— 演示文稿控件条搬进白板标题栏。
 *
 * 改造前控件条（PPT 播放 / 文档阅读 / 编辑文档 / 上传课件 / 自动播放 /
 * 同步学生全屏 / 全屏放映）是内容区顶部**独立的一条横条**，白白占掉一整行
 * 纵向空间。现在它改为 portal 进宿主在标题栏里预留的槽位。
 *
 * 三条不可破的契约：
 *   1. 有槽位 → 控件条在标题栏里，内容区不再有第二条控件条；
 *   2. 没槽位（整个浏览器全屏没有标题栏、LearningSurface 也没有）→ 内联兜底，
 *      行为与改造前完全一致；
 *   3. 焦点落在控件条上时，方向键归控件条自己，不再顺带翻页。
 */
describe('演示文稿控件条搬进标题栏（Issue IL0QDC）', () => {
  afterEach(() => cleanup());

  const data = { markdown: '# Slide 1\n---\n## Slide 2', fileType: 'md' };

  const renderWithSlot = (extra?: { onSlideChange?: (index: number, total: number) => void }) =>
    render(
      <WidgetHeaderSlotProvider>
        <div data-testid="fake-titlebar">
          <WidgetHeaderSlot />
        </div>
        <RevealPresentationWrapper
          elementId="pres-slot"
          data={data}
          userRole="teacher"
          onSlideChange={extra?.onSlideChange}
        />
      </WidgetHeaderSlotProvider>,
    );

  it('宿主提供槽位时，控件条落进标题栏，内容区不再有第二条', () => {
    renderWithSlot();

    const titlebar = screen.getByTestId('fake-titlebar');
    expect(titlebar.querySelector('[data-presentation-toolbar]')).toBeTruthy();
    expect(document.querySelectorAll('[data-presentation-toolbar]').length).toBe(1);
  });

  it('没有槽位时内联兜底：控件条仍在内容区顶部，工具栏语义不变', () => {
    render(<RevealPresentationWrapper elementId="pres-noslot" data={data} userRole="teacher" />);

    expect(screen.queryByTestId('widget-header-slot')).toBeNull();
    const toolbar = document.querySelector('[data-presentation-toolbar]');
    expect(toolbar).toBeTruthy();
    expect(toolbar?.getAttribute('role')).toBe('toolbar');
    expect(toolbar?.getAttribute('aria-label')).toBe('演示文稿控件');
  });

  it('控件条具备工具栏语义：分组 / 分隔线 / aria-pressed / 图标按钮带 aria-label', () => {
    renderWithSlot();

    const toolbar = document.querySelector('[data-presentation-toolbar]') as HTMLElement;
    expect(toolbar.getAttribute('role')).toBe('toolbar');
    expect(toolbar.getAttribute('aria-label')).toBe('演示文稿控件');
    expect(toolbar.querySelector('[role="group"][aria-label="演示模式"]')).toBeTruthy();
    expect(toolbar.querySelector('[role="group"][aria-label="课件与播放"]')).toBeTruthy();
    expect(toolbar.querySelector('[role="separator"]')).toBeTruthy();

    // 互斥的演示模式用 aria-pressed 表达当前态
    const ppt = toolbar.querySelector('button[aria-label="PPT 播放"]') as HTMLElement;
    expect(ppt.getAttribute('aria-pressed')).toBe('true');
    const doc = toolbar.querySelector('button[aria-label="文档阅读"]') as HTMLElement;
    expect(doc.getAttribute('aria-pressed')).toBe('false');

    // 窄宽时文字标签交由容器查询收起，图标按钮必须有 aria-label 兜底
    expect(ppt.querySelector('.presentation-control-label')).toBeTruthy();
    expect(ppt.getAttribute('title')).toBe('播放课件幻灯片 (PPT Mode)');
  });

  it('焦点在控件条内时方向键归控件条，不再顺带翻页', () => {
    const onSlideChange = vi.fn();
    renderWithSlot({ onSlideChange });

    const toolbar = document.querySelector('[data-presentation-toolbar]') as HTMLElement;
    const first = toolbar.querySelector('button') as HTMLElement;
    first.focus();
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: 'ArrowRight' });

    // 翻页没有被触发（改造前焦点落在按钮上时按方向键会既翻页又触发按钮）
    expect(onSlideChange).not.toHaveBeenCalled();
    // 原生 focusgroup 不可用时由漫游焦点兜底：焦点沿控件条移动
    if (!('focusGroup' in HTMLElement.prototype)) {
      expect(document.activeElement).not.toBe(first);
    }
  });

  it('白板全屏覆盖层：组件把控件条 portal 进覆盖层标题栏', () => {
    render(
      <FullscreenOverlay
        type="presentation"
        title="📽 演示文稿"
        data={{}}
        containerSize={{ width: 1200, height: 800 }}
        onClose={() => {}}
        lessonId="lesson-1"
        renderContent={() => <RevealPresentationWrapper elementId="pres-fs" data={data} userRole="teacher" />}
      />,
    );

    const slot = document.querySelector('[data-testid="widget-header-slot"]');
    expect(slot).toBeTruthy();
    expect(slot?.querySelector('[data-presentation-toolbar]')).toBeTruthy();
  });

  it('嵌套 provider：内层标题栏被隐藏时，控件条继承外层（覆盖层）槽位', () => {
    // 生产真实结构（白板全屏 / 铺满白板）：画布上那份组件在 inBrowserFullscreen 下
    // 标题栏整条退场 → 它自己的 WidgetHeaderSlot 不渲染 → own=null，
    // 于是必须回落到外层覆盖层的槽位。own ?? inherited 这条规则最容易写错，
    // 一旦退化成「只用自己那层」，控件条会 portal 进一个被隐藏的标题栏而彻底消失。
    render(
      <FullscreenOverlay
        type="presentation"
        title="📽 演示文稿"
        data={{}}
        containerSize={{ width: 1200, height: 800 }}
        onClose={() => {}}
        lessonId="lesson-1"
        renderContent={() => (
          <WidgetHeaderSlotProvider>
            {/* 模拟被隐藏的组件标题栏：provider 在，但不渲染槽位 */}
            <RevealPresentationWrapper elementId="pres-nested" data={data} userRole="teacher" />
          </WidgetHeaderSlotProvider>
        )}
      />,
    );

    const outerSlot = document.querySelector('[data-testid="widget-header-slot"]');
    expect(outerSlot).toBeTruthy();
    expect(outerSlot?.querySelector('[data-presentation-toolbar]')).toBeTruthy();
    // 全局只有一条控件条：既没丢，也没有重复渲染
    expect(document.querySelectorAll('[data-presentation-toolbar]').length).toBe(1);
  });

  it('窄宽降级后仍能知道「是哪份课件」与「正在上传」', () => {
    // 窄宽时 .presentation-control-label / -file-name 被 display:none 移出无障碍树，
    // 图标又是 aria-hidden —— 这些信息必须有 aria-label / title 兜底。
    render(
      <WidgetHeaderSlotProvider>
        <div data-testid="fake-titlebar">
          <WidgetHeaderSlot />
        </div>
        <RevealPresentationWrapper
          elementId="pres-file"
          data={{ fileUrl: '/uploads/a.pptx', fileName: '第三章.pptx', fileType: 'pptx', slideCount: 5 }}
          userRole="teacher"
        />
      </WidgetHeaderSlotProvider>,
    );

    const toolbar = document.querySelector('[data-presentation-toolbar]') as HTMLElement;
    // 课件类型徽标：文字可能被收起，aria-label 必须完整可读
    expect(toolbar.querySelector('[aria-label="PPTX 课件演示中"]')).toBeTruthy();
    // 清除按钮把当前文件名带进提示，窄宽下也不至于「不知道挂的是哪份」
    const clear = toolbar.querySelector('button[aria-label^="清除并切换回 Markdown"]') as HTMLElement;
    expect(clear).toBeTruthy();
    expect(clear.getAttribute('aria-label')).toContain('第三章.pptx');
    expect(clear.getAttribute('title')).toContain('第三章.pptx');
  });

  it('点过工具栏按钮后，空格 / PageDown 仍照常翻页', () => {
    // 守卫只该让出漫游焦点自己消费的方向键；把空格也吞掉会让教师在整堂课上
    // 每次点完按钮都得先点回内容区才能翻页。
    const onSlideChange = vi.fn();
    renderWithSlot({ onSlideChange });

    const toolbar = document.querySelector('[data-presentation-toolbar]') as HTMLElement;
    (toolbar.querySelector('button') as HTMLElement).focus();

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: ' ' });
    expect(onSlideChange).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'PageDown' });
    expect(onSlideChange).toHaveBeenCalledTimes(2);
  });
});
