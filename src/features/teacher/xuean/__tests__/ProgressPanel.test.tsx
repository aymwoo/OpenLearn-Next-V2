import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

/**
 * ProgressPanel：活动展开后应给插件留出教师端实时视图位（`xuean.activity.teacher`）。
 */
const getActivityProgressPanel = vi.hoisted(() => vi.fn());

const socketMock = vi.hoisted(() => {
  type MockHandler = (payload: unknown) => void;
  const handlers = new Map<string, MockHandler>();
  const emitted: Array<{ event: string; payload: unknown }> = [];
  return {
    handlers,
    emitted,
    socket: {
      emit: (event: string, payload: unknown) => {
        emitted.push({ event, payload });
      },
      on: (event: string, handler: MockHandler) => {
        handlers.set(event, handler);
      },
      off: (event: string) => {
        handlers.delete(event);
      },
    },
  };
});

vi.mock('../../../../services/socket-service', () => ({
  onSocketInstance: (listener: (socket: unknown) => void) => {
    listener(socketMock.socket);
    return () => {};
  },
}));

vi.mock('../../../../services/lessonActivitiesService.js', () => ({
  getActivityProgressPanel,
  verifyActivityProgress: vi.fn(),
  nudgeActivity: vi.fn(),
  syncActivityGrades: vi.fn(),
  syncLessonActivityGrades: vi.fn(),
  // 讨论留言视图（Issue IL1BEQ）与进度面板共用同一个服务模块
  getLessonDiscussions: vi.fn().mockResolvedValue({ ok: true, data: [] }),
  postLessonDiscussion: vi.fn(),
}));

vi.mock('../../../../context/AppDataContext.js', () => ({
  useOptionalAppData: () => ({ selectedLesson: 'lesson-1', students: [], liveClassSelectedClassId: 'class-1' }),
}));

vi.mock('../../../../plugin-host/extension-point-renderer', () => ({
  ExtensionPointRenderer: (props: {
    slot: string;
    slotProps?: { activityType?: string; progress?: unknown[]; revision?: number };
  }) => (
    <div
      data-testid="progress-panel-slot"
      data-slot={props.slot}
      data-activity-type={props.slotProps?.activityType}
      data-progress-count={props.slotProps?.progress?.length ?? 0}
      data-revision={props.slotProps?.revision ?? ''}
    />
  ),
}));

import { ProgressPanel } from '../ProgressPanel';

describe('ProgressPanel — 插件活动实时视图', () => {
  beforeEach(() => {
    getActivityProgressPanel.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        totalStudents: 2,
        activities: [
          {
            id: 'a1',
            lesson_id: 'lesson-1',
            order_index: 0,
            type: '@acme/lab:experiment',
            title: '虚拟实验',
            students: [
              {
                activity_id: 'a1',
                student_id: 'stu-1',
                status: 'submitted',
                progress_percent: 80,
                verified: 0,
                revision: 11,
              },
              {
                activity_id: 'a1',
                student_id: 'stu-2',
                status: 'graded',
                progress_percent: 100,
                verified: 1,
                score: 92,
                revision: 42,
              },
            ],
            summary: { total: 2, done: 1, pending: 1 },
          },
        ],
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    socketMock.handlers.clear();
    socketMock.emitted.length = 0;
  });

  it('展开活动后渲染 xuean.activity.teacher 槽位', async () => {
    render(<ProgressPanel />);

    const row = await screen.findByText('虚拟实验');
    fireEvent.click(row);

    await waitFor(() => {
      const slot = screen
        .getAllByTestId('progress-panel-slot')
        .find((el) => el.getAttribute('data-slot') === 'xuean.activity.teacher');
      expect(slot).toBeTruthy();
      expect(slot?.getAttribute('data-activity-type')).toBe('@acme/lab:experiment');
    });
  });

  it('展开活动后把逐生进度与最大 revision 传给插件', async () => {
    render(<ProgressPanel />);

    fireEvent.click(await screen.findByText('虚拟实验'));

    await waitFor(() => {
      const slot = screen
        .getAllByTestId('progress-panel-slot')
        .find((el) => el.getAttribute('data-slot') === 'xuean.activity.teacher');
      // 未上报的学生也由宿主补空行，插件不需要自己对齐名单
      expect(slot?.getAttribute('data-progress-count')).toBe('2');
      expect(slot?.getAttribute('data-revision')).toBe('42');
    });
  });

  it('挂载即订阅课节教师房间并监听进度事件', async () => {
    render(<ProgressPanel />);
    await screen.findByText('虚拟实验');

    expect(socketMock.emitted).toContainEqual({ event: 'join-room', payload: 'lesson-staff-lesson-1' });
    expect(socketMock.handlers.has('activity-progress-updated')).toBe(true);
  });

  it('收到本课节的进度事件后静默重拉（不切 loading 态）', async () => {
    render(<ProgressPanel />);
    await screen.findByText('虚拟实验');
    expect(getActivityProgressPanel).toHaveBeenCalledTimes(1);

    socketMock.handlers.get('activity-progress-updated')!({ lessonId: 'lesson-1', studentId: 'stu-1' });

    await waitFor(() => expect(getActivityProgressPanel).toHaveBeenCalledTimes(2));
    // 静默刷新不该把面板切回「加载进度…」
    expect(screen.queryByText('加载进度…')).toBeNull();
  });

  it('别的课节的进度事件不触发重拉', async () => {
    render(<ProgressPanel />);
    await screen.findByText('虚拟实验');
    expect(getActivityProgressPanel).toHaveBeenCalledTimes(1);

    socketMock.handlers.get('activity-progress-updated')!({ lessonId: 'lesson-2' });
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(getActivityProgressPanel).toHaveBeenCalledTimes(1);
  });

  it('传入 activityType 时只呈现本环节的活动（课中演示不铺开整节课）', async () => {
    getActivityProgressPanel.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        totalStudents: 2,
        activities: [
          {
            id: 'a-reading',
            lesson_id: 'lesson-1',
            order_index: 0,
            type: 'reading',
            title: '预习：阅读材料',
            students: [],
            summary: { total: 2, done: 2, pending: 0 },
          },
          {
            id: 'a-submission',
            lesson_id: 'lesson-1',
            order_index: 1,
            type: 'submission',
            title: '研读：提交收获',
            students: [],
            summary: { total: 2, done: 1, pending: 1 },
          },
          {
            id: 'a-form',
            lesson_id: 'lesson-1',
            order_index: 2,
            type: 'form',
            title: '表单：课堂自评',
            students: [],
            summary: { total: 2, done: 0, pending: 2 },
          },
        ],
      },
    });

    render(<ProgressPanel activityType="submission" />);

    expect(await screen.findByText('研读：提交收获')).toBeTruthy();
    expect(screen.queryByText('预习：阅读材料')).toBeNull();
    expect(screen.queryByText('表单：课堂自评')).toBeNull();
  });

  it('当前环节没有对应类型的活动时给出环节级空态', async () => {
    getActivityProgressPanel.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        totalStudents: 2,
        activities: [
          {
            id: 'a-reading',
            lesson_id: 'lesson-1',
            order_index: 0,
            type: 'reading',
            title: '预习：阅读材料',
            students: [],
            summary: { total: 2, done: 0, pending: 2 },
          },
        ],
      },
    });

    render(<ProgressPanel activityType="quiz" />);

    expect(await screen.findByText('本环节还没有对应的活动')).toBeTruthy();
    expect(screen.queryByText('预习：阅读材料')).toBeNull();
  });

  it('讨论活动不受环节类型过滤，列表行显示留言数、展开后呈现留言视图（Issue IL1BEQ）', async () => {
    getActivityProgressPanel.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        totalStudents: 2,
        activities: [
          {
            id: 'a-reading',
            lesson_id: 'lesson-1',
            order_index: 0,
            type: 'reading',
            title: '预习：阅读材料',
            students: [],
            summary: { total: 2, done: 2, pending: 0 },
          },
          {
            id: 'a-discussion',
            lesson_id: 'lesson-1',
            order_index: 1,
            type: 'discussion',
            title: '课堂讨论：你怎么看',
            config_json: JSON.stringify({ prompt: '说说你的观点' }),
            discussionCount: 3,
            students: [],
            summary: { total: 2, done: 1, pending: 1 },
          },
        ],
      },
    });

    render(<ProgressPanel activityType="reading" />);

    // 阅读环节里仍能看到讨论活动 —— 讨论是跨环节的课堂互动
    expect(await screen.findByText('课堂讨论：你怎么看')).toBeTruthy();
    expect(screen.getByTestId('discussion-count-badge').textContent).toContain('3');

    fireEvent.click(screen.getByText('课堂讨论：你怎么看'));
    expect(await screen.findByTestId('discussion-thread')).toBeTruthy();
    // 讨论活动没有插件视图时不应渲染插件槽位之外的空白；这里只断言宿主视图存在
    expect(screen.getByText('说说你的观点')).toBeTruthy();
  });

  it('演示学情标记为「演示」，不展示已批阅成绩与完成度（Issue IL0PCW）', async () => {
    getActivityProgressPanel.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        totalStudents: 2,
        activities: [
          {
            id: 'a1',
            lesson_id: 'lesson-1',
            order_index: 0,
            type: 'reading',
            title: '演示活动',
            students: [
              {
                activity_id: 'a1',
                student_id: '王思远',
                status: 'graded',
                progress_percent: 100,
                verified: 1,
                score: 90,
                submission_json: '{"demo":true}',
                is_demo: true,
                revision: 1,
              },
              {
                activity_id: 'a1',
                student_id: '李梦琪',
                status: 'not_started',
                progress_percent: 0,
                verified: 0,
                revision: 0,
              },
            ],
            summary: { total: 2, done: 0, pending: 1, demoCount: 1 },
          },
        ],
      },
    });

    render(<ProgressPanel />);
    fireEvent.click(await screen.findByText('演示活动'));

    expect(await screen.findByText('演示')).toBeTruthy();
    expect(screen.getByText('演示数据')).toBeTruthy();
    expect(screen.getByText('演示样例，非真实作答')).toBeTruthy();
    expect(screen.getByRole('note')).toBeTruthy();
    expect(screen.queryByText('已批阅')).toBeNull();
    expect(screen.queryByText('90')).toBeNull();
    expect(screen.queryByText('100%')).toBeNull();
    expect(screen.queryByTitle('同步该学生成绩到学期成绩册')).toBeNull();
  });
});
