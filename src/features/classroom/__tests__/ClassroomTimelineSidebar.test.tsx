import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { ClassroomTimelineSidebar, stripHtml, type TimelineSegmentItem } from '../ClassroomTimelineSidebar';
import type { WhiteboardPageItem } from '../../whiteboard/InteractiveWhiteboard';
import type { StudentProgressType } from '../../../types/app';
import { setModePacksEnabledForTests } from '../mode-pack/flags';

// Mock ExtensionPointRenderer to avoid complex plugin-host dependencies
vi.mock('../../../plugin-host/extension-point-renderer', () => ({
  ExtensionPointRenderer: (props: {
    slot: string;
    slotProps?: { segmentProgress?: { completed: number; total: number; percent: number } | null };
  }) => (
    <div
      data-testid="extension-point-renderer"
      data-slot={props.slot}
      data-segment-progress={
        props.slotProps?.segmentProgress
          ? `${props.slotProps.segmentProgress.completed}/${props.slotProps.segmentProgress.total}`
          : ''
      }
    />
  ),
}));

const { mockGetLessonActivities } = vi.hoisted(() => ({ mockGetLessonActivities: vi.fn() }));
const { mockGetOpenState, mockSetOpenState, mockBulkOpenState, mockResetOpenState } = vi.hoisted(() => ({
  mockGetOpenState: vi.fn(),
  mockSetOpenState: vi.fn(),
  mockBulkOpenState: vi.fn(),
  mockResetOpenState: vi.fn(),
}));

vi.mock('../../../services/lessonActivitiesService.js', () => ({
  getLessonActivities: mockGetLessonActivities,
}));

vi.mock('../../../services/openStateService.js', () => ({
  getOpenState: mockGetOpenState,
  setOpenState: mockSetOpenState,
  bulkOpenState: mockBulkOpenState,
  resetOpenState: mockResetOpenState,
  EMPTY_OPEN_STATE: { segments: {}, activities: {} },
  stateOf: (
    state: { segments: Record<string, string>; activities: Record<string, string> },
    kind: string,
    id: string,
  ) => (kind === 'segment' ? state.segments[id] : state.activities[id]) ?? 'follow',
  countOpenStates: (
    state: { segments: Record<string, string>; activities: Record<string, string> },
    kind: string,
    ids: string[],
  ) => {
    const counts: { follow: number; open: number; closed: number } = { follow: 0, open: 0, closed: 0 };
    for (const id of ids) {
      const value: string = (kind === 'segment' ? state.segments[id] : state.activities[id]) ?? 'follow';
      if (value === 'follow' || value === 'open' || value === 'closed') counts[value] += 1;
    }
    return counts;
  },
}));

describe('ClassroomTimelineSidebar', () => {
  beforeEach(() => {
    mockGetLessonActivities.mockResolvedValue({ ok: true, data: [] });
    mockGetOpenState.mockResolvedValue({ ok: true, data: { segments: {}, activities: {} } });
    const okResult = { ok: true, data: { openState: { segments: {}, activities: {} } } };
    mockSetOpenState.mockResolvedValue(okResult);
    mockBulkOpenState.mockResolvedValue(okResult);
    mockResetOpenState.mockResolvedValue(okResult);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    setModePacksEnabledForTests(null);
  });

  const mockSegments: TimelineSegmentItem[] = [
    { id: 'seg-1', title: '环节一：热身导入', duration: '5m', notes: '<p>热身练习</p>' },
    { id: 'seg-2', title: '环节二：算法实战', duration: '15m', notes: '实战演练' },
  ];

  const mockPages: WhiteboardPageItem[] = [
    { id: 'page-1', title: '导入页', segmentId: 'seg-1', order: 0 },
    { id: 'page-2', title: '实战页', segmentId: 'seg-2', order: 1 },
  ];

  const defaultProps = {
    timelineSegments: mockSegments,
    activeSegmentId: 'seg-1',
    whiteboardPages: mockPages,
    currentWhiteboardPage: 0,
    expandedSegmentMap: { 'seg-1': true, 'seg-2': false },
    elements: [{ id: 'el-1', data: JSON.stringify({ page: 0 }) }],
    selectedLesson: 'lesson-101',
    lang: 'zh',
    onToggleAllSegments: vi.fn(),
    onToggleSegmentExpand: vi.fn(),
    onAddPage: vi.fn(),
    onCollapse: vi.fn(),
    onSelectPage: vi.fn(),
    onStartSegment: vi.fn(),
    getPagesForSegment: vi.fn((seg: TimelineSegmentItem) => {
      if (seg.id === 'seg-1') return [{ page: mockPages[0], globalIdx: 0 }];
      if (seg.id === 'seg-2') return [{ page: mockPages[1], globalIdx: 1 }];
      return [];
    }),
  };

  it('正确渲染环节与白板页面信息', () => {
    render(<ClassroomTimelineSidebar {...defaultProps} />);
    expect(screen.getByText('教学环节进度表')).toBeTruthy();
    expect(screen.getByText(/2 环节/)).toBeTruthy();
    expect(screen.getByText(/2 页面/)).toBeTruthy();
    expect(screen.getByText('环节一：热身导入')).toBeTruthy();
    expect(screen.getByText('环节二：算法实战')).toBeTruthy();
    // 激活的环节显示“演示中”
    expect(screen.getByText('演示中')).toBeTruthy();
  });

  it('标题与统计信息分行显示且留有间距（IL19AT）', () => {
    render(<ClassroomTimelineSidebar {...defaultProps} />);
    const group = screen.getByTestId('timeline-heading-group');
    const title = screen.getByTestId('timeline-heading-title');
    const stats = screen.getByTestId('timeline-heading-stats');

    // 两行必须是同一纵向容器内的兄弟块级元素，不能塞进同一个 flex 行
    expect(title.parentElement).toBe(stats.parentElement);
    expect(title.parentElement).toBe(group);
    expect(title.tagName).toBe('H3');
    expect(group.className).toContain('flex-col');
    expect(group.className).toContain('gap-0.5');
  });

  it('标题与快捷操作按钮分行显示，避免窄侧栏横向挤压（IL19AV）', () => {
    render(<ClassroomTimelineSidebar {...defaultProps} />);
    const header = screen.getByTestId('timeline-header');
    const heading = screen.getByTestId('timeline-heading-group');
    const collapseBtn = screen.getByTitle('收起边栏以扩大白板视野');

    // 顶栏是纵向容器；标题组与按钮组是同一容器的兄弟行，不能挤在同一 flex 行
    expect(header.className).toContain('flex-col');
    expect(heading.parentElement?.parentElement).toBe(header);
    expect(collapseBtn.parentElement?.parentElement).toBe(header);
    expect(heading.parentElement).not.toBe(collapseBtn.parentElement);
  });

  it('点击展开/折叠与全部折叠按钮触发对应回调', () => {
    const onToggleAllSegments = vi.fn();
    const onToggleSegmentExpand = vi.fn();
    render(
      <ClassroomTimelineSidebar
        {...defaultProps}
        onToggleAllSegments={onToggleAllSegments}
        onToggleSegmentExpand={onToggleSegmentExpand}
      />,
    );

    const toggleAllBtn = screen.getByTitle('全部展开/折叠抽屉');
    fireEvent.click(toggleAllBtn);
    expect(onToggleAllSegments).toHaveBeenCalledTimes(1);

    // 点击环节二卡片
    const seg2Title = screen.getByText('环节二：算法实战');
    fireEvent.click(seg2Title);
    expect(onToggleSegmentExpand).toHaveBeenCalledWith('seg-2');
  });

  it('点击加页与收起边栏触发相应回调', () => {
    const onAddPage = vi.fn();
    const onCollapse = vi.fn();
    render(<ClassroomTimelineSidebar {...defaultProps} onAddPage={onAddPage} onCollapse={onCollapse} />);

    const addPageBtn = screen.getByTitle('新建白板页面');
    fireEvent.click(addPageBtn);
    expect(onAddPage).toHaveBeenCalledTimes(1);

    const collapseBtn = screen.getByTitle('收起边栏以扩大白板视野');
    fireEvent.click(collapseBtn);
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it('点击白板页面大纲中的页面切换页面', () => {
    const onSelectPage = vi.fn();
    render(<ClassroomTimelineSidebar {...defaultProps} onSelectPage={onSelectPage} />);

    // seg-1 是展开的，大纲中包含导入页 (P1)
    const pageItem = screen.getByText('导入页');
    fireEvent.click(pageItem);
    expect(onSelectPage).toHaveBeenCalledWith(0, 'seg-1');
  });

  it('点击非激活环节的广播按钮触发 onStartSegment', () => {
    const onStartSegment = vi.fn();
    render(<ClassroomTimelineSidebar {...defaultProps} onStartSegment={onStartSegment} />);

    // seg-2 未激活，应该有广播按钮
    const broadcastBtn = screen.getByTitle('广播此环节');
    fireEvent.click(broadcastBtn);
    expect(onStartSegment).toHaveBeenCalledWith(mockSegments[1]);
  });

  it('共享页只会在正在演示的环节上标记「当前」', () => {
    const sharedPages: WhiteboardPageItem[] = [{ id: 'page-shared', title: '共享页', order: 0 }];
    render(
      <ClassroomTimelineSidebar
        {...defaultProps}
        whiteboardPages={sharedPages}
        expandedSegmentMap={{ 'seg-1': true, 'seg-2': true }}
        getPagesForSegment={() => [{ page: sharedPages[0], globalIdx: 0 }]}
      />,
    );

    // 共享页在每个环节的大纲里都出现，但「当前」只属于激活的环节一。
    expect(screen.getAllByText('共享页')).toHaveLength(2);
    expect(screen.getAllByText('当前')).toHaveLength(1);
  });

  it('页面组件计数只统计本环节可见的组件', () => {
    const elements = [
      { id: 'el-a', type: 'pen', data: JSON.stringify({ page: 0, segmentId: 'seg-1' }) },
      { id: 'el-b', type: 'pen', data: JSON.stringify({ page: 0, segmentId: 'seg-2' }) },
      { id: 'el-c', type: 'pen', data: JSON.stringify({ page: 0, segmentId: 'seg-1' }) },
      // page_meta 不参与页内组件计数
      { id: 'meta', type: 'page_meta', data: JSON.stringify({ pages: [] }) },
    ];
    render(
      <ClassroomTimelineSidebar
        {...defaultProps}
        elements={elements}
        expandedSegmentMap={{ 'seg-1': true, 'seg-2': true }}
        getPagesForSegment={(seg) => [{ page: mockPages[seg.id === 'seg-1' ? 0 : 1], globalIdx: 0 }]}
      />,
    );

    expect(screen.getByText('2 组件')).toBeTruthy();
    expect(screen.getByText('1 组件')).toBeTruthy();
  });

  it('未选择课节时展示引导文案', () => {
    render(<ClassroomTimelineSidebar {...defaultProps} selectedLesson={null} />);
    expect(screen.getByText('请选择一个课节加载流程表')).toBeTruthy();
  });

  it('内置白板页面大纲也渲染 classroom.outline，供插件追加条目', () => {
    render(<ClassroomTimelineSidebar {...defaultProps} />);

    // 内置页列表仍在
    expect(screen.getByText('白板页面大纲')).toBeTruthy();
    // 追加区走的是同一个槽位，插件无需依赖第三方 Mode Pack 才能插入条目
    const outlineSlots = screen
      .getAllByTestId('extension-point-renderer')
      .filter((el) => el.getAttribute('data-slot') === 'classroom.outline');
    expect(outlineSlots.length).toBeGreaterThan(0);
  });

  it('每个白板页行都渲染 classroom.outline.page_action，且点击不切页', () => {
    const onSelectPage = vi.fn();
    render(<ClassroomTimelineSidebar {...defaultProps} onSelectPage={onSelectPage} />);

    const pageActionSlots = screen
      .getAllByTestId('extension-point-renderer')
      .filter((el) => el.getAttribute('data-slot') === 'classroom.outline.page_action');
    // defaultProps 里 seg-1 展开且只有一页
    expect(pageActionSlots).toHaveLength(1);

    fireEvent.click(pageActionSlots[0]);
    expect(onSelectPage).not.toHaveBeenCalled();
  });

  it('页行按所在环节注入班级完成度（segmentProgress）', () => {
    const progress = [
      { student_id: 's1', lesson_id: 'lesson-101', completed_segments: '["seg-1"]' },
      { student_id: 's2', lesson_id: 'lesson-101', completed_segments: '["seg-1","seg-2"]' },
      { student_id: 's3', lesson_id: 'lesson-101', completed_segments: '[]' },
      // 脏数据不应把整块面板炸掉
      { student_id: 's4', lesson_id: 'lesson-101', completed_segments: 'not-json' },
    ] as unknown as StudentProgressType[];

    render(<ClassroomTimelineSidebar {...defaultProps} liveClassStudentProgress={progress} />);

    const pageActionSlots = screen
      .getAllByTestId('extension-point-renderer')
      .filter((el) => el.getAttribute('data-slot') === 'classroom.outline.page_action');
    // seg-1 展开且只有一页：4 人里 2 人已完成该环节
    expect(pageActionSlots).toHaveLength(1);
    expect(pageActionSlots[0].getAttribute('data-segment-progress')).toBe('2/4');
  });

  it('学案环节展开时列出课时活动，并为每行渲染 classroom.outline.activity_action', async () => {
    setModePacksEnabledForTests(true);
    mockGetLessonActivities.mockResolvedValue({
      ok: true,
      data: [
        { id: 'a1', title: '阅读材料', type: 'reading', order_index: 0 },
        { id: 'a2', title: '随堂测验', type: 'quiz', order_index: 1 },
      ],
    });
    const xueanSegments: TimelineSegmentItem[] = [{ id: 'seg-x', title: '研读环节', type: 'xuean' }];

    render(
      <ClassroomTimelineSidebar
        {...defaultProps}
        timelineSegments={xueanSegments}
        activeSegmentId="seg-x"
        expandedSegmentMap={{ 'seg-x': true }}
        getPagesForSegment={() => []}
      />,
    );

    expect(await screen.findByText('阅读材料')).toBeTruthy();
    expect(screen.getByText('随堂测验')).toBeTruthy();
    // 教师端按 includeHidden 拉取：未发布活动也进大纲（以禁用行呈现）
    expect(mockGetLessonActivities).toHaveBeenCalledWith('lesson-101', { includeHidden: true });

    const actionSlots = screen
      .getAllByTestId('extension-point-renderer')
      .filter((el) => el.getAttribute('data-slot') === 'classroom.outline.activity_action');
    expect(actionSlots).toHaveLength(2);
  });

  it('学案环节按显式归属与类型规则归类，切换环节时大纲随环节变化', async () => {
    setModePacksEnabledForTests(true);
    mockGetLessonActivities.mockResolvedValue({
      ok: true,
      data: [
        { id: 'a1', title: '阅读材料', type: 'reading', segment_id: 'seg-preview' },
        { id: 'a2', title: '随堂测验', type: 'quiz', segment_id: 'seg-drill' },
        { id: 'a3', title: '课堂讨论', type: 'discussion' },
      ],
    });
    const xueanSegments: TimelineSegmentItem[] = [
      { id: 'seg-preview', title: '预习', type: 'xuean:preview' },
      { id: 'seg-study', title: '研读', type: 'xuean' },
      { id: 'seg-drill', title: '练习', type: 'xuean:drill' },
    ];

    render(
      <ClassroomTimelineSidebar
        {...defaultProps}
        timelineSegments={xueanSegments}
        activeSegmentId="seg-preview"
        expandedSegmentMap={{ 'seg-preview': true, 'seg-study': true, 'seg-drill': true }}
        getPagesForSegment={() => []}
      />,
    );

    await screen.findByText('课堂讨论');
    const pane = (id: string) =>
      screen.getAllByTestId('mode-pack-outline-xuean').find((el) => el.getAttribute('data-segment-id') === id)!;

    expect(within(pane('seg-preview')).getByText('阅读材料')).toBeTruthy();
    expect(within(pane('seg-preview')).queryByText('随堂测验')).toBeNull();
    expect(within(pane('seg-study')).getByText('课堂讨论')).toBeTruthy();
    expect(within(pane('seg-drill')).getByText('随堂测验')).toBeTruthy();
    expect(screen.queryByTestId('xuean-unassigned-activities')).toBeNull();
  });

  it('学案活动序号按展示顺序全课节连续编号，不随环节重置（IL15OT）', async () => {
    setModePacksEnabledForTests(true);
    mockGetLessonActivities.mockResolvedValue({
      ok: true,
      data: [
        { id: 'a1', title: '活动一', type: 'reading', segment_id: 'seg-preview' },
        { id: 'a2', title: '活动二', type: 'reading', segment_id: 'seg-preview' },
        { id: 'a3', title: '活动三', type: 'quiz', segment_id: 'seg-drill' },
        { id: 'a4', title: '活动四', type: 'quiz', segment_id: 'seg-drill' },
        { id: 'a5', title: '插件活动', type: 'prov_openai:essay' },
      ],
    });
    const xueanSegments: TimelineSegmentItem[] = [
      { id: 'seg-preview', title: '预习', type: 'xuean:preview' },
      { id: 'seg-drill', title: '练习', type: 'xuean:drill' },
    ];

    render(
      <ClassroomTimelineSidebar
        {...defaultProps}
        timelineSegments={xueanSegments}
        activeSegmentId="seg-preview"
        expandedSegmentMap={{ 'seg-preview': true, 'seg-drill': true }}
        getPagesForSegment={() => []}
      />,
    );

    await screen.findByText('活动四');
    const rowFor = (title: string) =>
      screen.getAllByTestId('outline-xuean-activity-row').find((row) => within(row).queryByText(title))!;

    // 未归属区在最上方先占 A1，各环节随后依次递增，不再各自从 A1 重排。
    expect(within(rowFor('插件活动')).getByText('A1')).toBeTruthy();
    expect(within(rowFor('活动一')).getByText('A2')).toBeTruthy();
    expect(within(rowFor('活动二')).getByText('A3')).toBeTruthy();
    expect(within(rowFor('活动三')).getByText('A4')).toBeTruthy();
    expect(within(rowFor('活动四')).getByText('A5')).toBeTruthy();
  });

  it('无法归类到环节的学案活动在「未归属」兜底区展示', async () => {
    setModePacksEnabledForTests(true);
    mockGetLessonActivities.mockResolvedValue({
      ok: true,
      data: [{ id: 'a9', title: '插件活动', type: 'prov_openai:essay' }],
    });
    const xueanSegments: TimelineSegmentItem[] = [{ id: 'seg-x', title: '研读', type: 'xuean' }];

    render(
      <ClassroomTimelineSidebar
        {...defaultProps}
        timelineSegments={xueanSegments}
        activeSegmentId="seg-x"
        expandedSegmentMap={{ 'seg-x': true }}
        getPagesForSegment={() => []}
      />,
    );

    const fallback = await screen.findByTestId('xuean-unassigned-activities');
    expect(within(fallback).getByText('插件活动')).toBeTruthy();
    expect(screen.queryAllByTestId('outline-xuean-activity-row')).toHaveLength(1);
  });

  it('课中可切换环节与学案活动开放状态，并批量恢复跟随', async () => {
    setModePacksEnabledForTests(true);
    mockGetLessonActivities.mockResolvedValue({
      ok: true,
      data: [{ id: 'act-1', title: '活动一', type: 'reading', segment_id: 'seg-1', order_index: 0 }],
    });
    const xueanSegments: TimelineSegmentItem[] = [{ id: 'seg-1', title: '环节一：热身导入', type: 'xuean:preview' }];
    render(
      <ClassroomTimelineSidebar
        {...defaultProps}
        timelineSegments={xueanSegments}
        activeSegmentId="seg-1"
        expandedSegmentMap={{ 'seg-1': true }}
        getPagesForSegment={() => []}
      />,
    );

    const segmentSelect = await screen.findByRole('combobox', { name: /环节一：热身导入/ });
    fireEvent.change(segmentSelect, { target: { value: 'closed' } });
    await waitFor(() =>
      expect(mockSetOpenState).toHaveBeenCalledWith('lesson-101', {
        kind: 'segment',
        id: 'seg-1',
        state: 'closed',
      }),
    );

    const activitySelect = await screen.findByRole('combobox', { name: /活动一/ });
    fireEvent.change(activitySelect, { target: { value: 'open' } });
    await waitFor(() =>
      expect(mockSetOpenState).toHaveBeenCalledWith('lesson-101', {
        kind: 'activity',
        id: 'act-1',
        state: 'open',
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /恢复跟随/ }));
    await waitFor(() => expect(mockResetOpenState).toHaveBeenCalledWith('lesson-101'));
  });

  describe('IL15Q3 左栏活动行可点即进入', () => {
    const xueanSegments: TimelineSegmentItem[] = [
      { id: 'seg-preview', title: '预习', type: 'xuean:preview' },
      { id: 'seg-drill', title: '练习', type: 'xuean:drill' },
    ];

    function renderSidebar(extra: Record<string, unknown> = {}) {
      return render(
        <ClassroomTimelineSidebar
          {...defaultProps}
          timelineSegments={xueanSegments}
          activeSegmentId="seg-preview"
          expandedSegmentMap={{ 'seg-preview': true, 'seg-drill': true }}
          getPagesForSegment={() => []}
          {...extra}
        />,
      );
    }

    it('点击活动行触发 onSelectActivity，并带上归属环节', async () => {
      setModePacksEnabledForTests(true);
      mockGetLessonActivities.mockResolvedValue({
        ok: true,
        data: [
          { id: 'a1', title: '阅读材料', type: 'reading', segment_id: 'seg-preview', visible: 1 },
          { id: 'a2', title: '随堂测验', type: 'quiz', segment_id: 'seg-drill', visible: 1 },
        ],
      });
      const onSelectActivity = vi.fn();
      renderSidebar({ onSelectActivity });

      fireEvent.click(await screen.findByText('阅读材料'));
      expect(onSelectActivity).toHaveBeenLastCalledWith({
        id: 'a1',
        type: 'reading',
        segmentId: 'seg-preview',
      });

      fireEvent.click(screen.getByText('随堂测验'));
      expect(onSelectActivity).toHaveBeenLastCalledWith({ id: 'a2', type: 'quiz', segmentId: 'seg-drill' });
    });

    it('未发布 / 未到发布时间的活动行禁用并给出原因提示', async () => {
      setModePacksEnabledForTests(true);
      mockGetLessonActivities.mockResolvedValue({
        ok: true,
        data: [
          { id: 'a-draft', title: '草稿活动', type: 'quiz', segment_id: 'seg-drill', visible: 0 },
          {
            id: 'a-scheduled',
            title: '定时活动',
            type: 'quiz',
            segment_id: 'seg-drill',
            visible: 1,
            release_at: Date.now() + 60 * 60 * 1000,
          },
        ],
      });
      const onSelectActivity = vi.fn();
      renderSidebar({ onSelectActivity });

      const draftRow = (await screen.findByText('草稿活动')).closest(
        '[data-testid="outline-xuean-activity-row"]',
      ) as HTMLElement;
      const scheduledRow = screen
        .getByText('定时活动')
        .closest('[data-testid="outline-xuean-activity-row"]') as HTMLElement;
      for (const row of [draftRow, scheduledRow]) {
        expect(row.getAttribute('data-published')).toBe('false');
        const jumpButton = within(row).getByTestId('outline-xuean-activity-jump') as HTMLButtonElement;
        expect(jumpButton.disabled).toBe(true);
        expect(jumpButton.getAttribute('title')).toContain('尚未发布给学生');
        fireEvent.click(row);
        fireEvent.click(jumpButton);
      }
      expect(onSelectActivity).not.toHaveBeenCalled();
    });

    it('当前活动行高亮并标记 aria-current', async () => {
      setModePacksEnabledForTests(true);
      mockGetLessonActivities.mockResolvedValue({
        ok: true,
        data: [
          { id: 'a1', title: '阅读材料', type: 'reading', segment_id: 'seg-preview', visible: 1 },
          { id: 'a2', title: '课堂讨论', type: 'discussion', segment_id: 'seg-preview', visible: 1 },
        ],
      });
      renderSidebar({ onSelectActivity: vi.fn(), activeActivityId: 'a2' });

      const currentRow = (await screen.findByText('课堂讨论')).closest(
        '[data-testid="outline-xuean-activity-row"]',
      ) as HTMLElement;
      const otherRow = screen
        .getByText('阅读材料')
        .closest('[data-testid="outline-xuean-activity-row"]') as HTMLElement;
      expect(within(currentRow).getByTestId('outline-xuean-activity-jump').getAttribute('aria-current')).toBe('true');
      expect(within(currentRow).getByText('当前')).toBeTruthy();
      expect(within(otherRow).getByTestId('outline-xuean-activity-jump').getAttribute('aria-current')).toBeNull();
    });

    it('插件动作按钮点击不触发整行跳转', async () => {
      setModePacksEnabledForTests(true);
      mockGetLessonActivities.mockResolvedValue({
        ok: true,
        data: [{ id: 'a1', title: '阅读材料', type: 'reading', segment_id: 'seg-preview', visible: 1 }],
      });
      const onSelectActivity = vi.fn();
      renderSidebar({ onSelectActivity });

      await screen.findByText('阅读材料');
      const action = screen
        .getAllByTestId('extension-point-renderer')
        .find((el) => el.getAttribute('data-slot') === 'classroom.outline.activity_action')!;
      fireEvent.click(action);
      expect(onSelectActivity).not.toHaveBeenCalled();
    });

    it('未归属区活动行不带环节归属（由宿主按类型兜底）', async () => {
      setModePacksEnabledForTests(true);
      mockGetLessonActivities.mockResolvedValue({
        ok: true,
        data: [{ id: 'a9', title: '插件活动', type: 'prov_openai:essay', visible: 1 }],
      });
      const onSelectActivity = vi.fn();
      renderSidebar({ onSelectActivity });

      fireEvent.click(await screen.findByText('插件活动'));
      expect(onSelectActivity).toHaveBeenCalledWith({ id: 'a9', type: 'prov_openai:essay', segmentId: null });
    });
  });

  describe('stripHtml 工具函数', () => {
    it('清除 HTML 标签并格式化空白', () => {
      expect(stripHtml('<p>Hello <b>World</b>&nbsp;!</p>')).toBe('Hello World !');
      expect(stripHtml('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe('<script>alert(1)</script>');
      expect(stripHtml('')).toBe('');
      expect(stripHtml(undefined)).toBe('');
    });
  });
});
