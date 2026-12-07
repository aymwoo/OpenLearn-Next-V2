import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { XueanStudentModeWorkspace, XueanTeacherModeWorkspace } from '../XueanModeWorkspace';

vi.mock('../../../teacher/xuean/ProgressPanel', () => ({
  ProgressPanel: (props: { activityType?: string | null }) => (
    <div data-testid="progress-panel" data-activity-type={props.activityType ?? ''} />
  ),
}));

vi.mock('../../../student/xuean/StudentXueanView', () => ({
  StudentXueanView: (props: { lessonId: string }) => (
    <div data-testid="student-xuean-view" data-lesson-id={props.lessonId} />
  ),
}));

const flow = {
  snapshot: {
    lessonId: 'les-1',
    classId: 'cls-1',
    stage: 'IN_CLASS_TEACHING',
    activeSegmentId: 'seg-x',
    segments: [],
    students: [],
    onlineStudentIds: [],
    attempts: [],
  },
  setActiveSegment: async () => undefined,
  advanceStage: async () => undefined,
  sendMessage: async () => ({ ok: true }),
};

afterEach(() => {
  cleanup();
});

describe('XueanModeWorkspace', () => {
  it('教师工作区挂载 ProgressPanel', () => {
    render(
      <XueanTeacherModeWorkspace
        segment={{ id: 'seg-x', type: 'xuean', title: '自学' }}
        lessonId="les-1"
        classId="cls-1"
        flow={flow as never}
      />,
    );
    const root = screen.getByTestId('mode-xuean-workspace');
    expect(root.getAttribute('data-role')).toBe('teacher');
    expect(screen.getByTestId('progress-panel')).toBeTruthy();
  });

  it('教师工作区按当前环节类型收窄活动（预习→阅读 / 研读→作品提交 / 练习→测验）', () => {
    const cases = [
      { type: 'xuean:preview', expected: 'reading' },
      { type: 'xuean', expected: 'submission' },
      { type: 'xuean:drill', expected: 'quiz' },
    ];
    for (const item of cases) {
      const { unmount } = render(
        <XueanTeacherModeWorkspace
          segment={{ id: `seg-${item.expected}`, type: item.type, title: '环节' }}
          lessonId="les-1"
          classId="cls-1"
          flow={flow as never}
        />,
      );
      expect(screen.getByTestId('progress-panel').getAttribute('data-activity-type')).toBe(item.expected);
      unmount();
    }
    // 非学案环节不做类型收窄：保留整节课活动全景（不传 activityType）。
    render(
      <XueanTeacherModeWorkspace
        segment={{ id: 'seg-wb', type: 'whiteboard', title: '白板' }}
        lessonId="les-1"
        classId="cls-1"
        flow={flow as never}
      />,
    );
    expect(screen.getByTestId('progress-panel').getAttribute('data-activity-type')).toBe('');
  });

  it('学生工作区挂载 StudentXueanView 并透传 lessonId', () => {
    render(
      <XueanStudentModeWorkspace
        segment={{ id: 'seg-x', type: 'xuean', title: '自学' }}
        lessonId="les-1"
        classId="cls-1"
        flow={flow as never}
      />,
    );
    const root = screen.getByTestId('mode-xuean-workspace');
    expect(root.getAttribute('data-role')).toBe('student');
    expect(screen.getByTestId('student-xuean-view').getAttribute('data-lesson-id')).toBe('les-1');
  });

  it('教师工作区提供上/下一环节导航，按当前环节显示位置', () => {
    const stepSegment = vi.fn();
    const navigableFlow = {
      ...flow,
      snapshot: {
        ...flow.snapshot,
        activeSegmentId: 'seg-b',
        segments: [{ id: 'seg-a' }, { id: 'seg-b' }, { id: 'seg-c' }],
      },
      stepSegment,
    };
    render(
      <XueanTeacherModeWorkspace
        segment={{ id: 'seg-b', type: 'xuean:study', title: '自学' }}
        lessonId="les-1"
        classId="cls-1"
        flow={navigableFlow as never}
      />,
    );
    expect(screen.getByTestId('xuean-segment-position').textContent).toBe('2 / 3');
    const prev = screen.getByTestId('xuean-segment-prev');
    const next = screen.getByTestId('xuean-segment-next');
    expect(prev.getAttribute('aria-disabled')).toBe('false');
    expect(next.getAttribute('aria-disabled')).toBe('false');
    fireEvent.click(prev);
    fireEvent.click(next);
    expect(stepSegment.mock.calls).toEqual([[-1], [1]]);
  });

  it('首/尾环节标记 aria-disabled 且 JS 守卫阻止越界激活', () => {
    const cases = [
      { id: 'seg-a', prevDisabled: true, nextDisabled: false },
      { id: 'seg-c', prevDisabled: false, nextDisabled: true },
    ];
    for (const item of cases) {
      const stepSegment = vi.fn();
      const { unmount } = render(
        <XueanTeacherModeWorkspace
          segment={{ id: item.id, type: 'xuean', title: '环节' }}
          lessonId="les-1"
          classId="cls-1"
          flow={
            {
              ...flow,
              snapshot: {
                ...flow.snapshot,
                activeSegmentId: item.id,
                segments: [{ id: 'seg-a' }, { id: 'seg-b' }, { id: 'seg-c' }],
              },
              stepSegment,
            } as never
          }
        />,
      );
      expect(screen.getByTestId('xuean-segment-prev').getAttribute('aria-disabled')).toBe(String(item.prevDisabled));
      expect(screen.getByTestId('xuean-segment-next').getAttribute('aria-disabled')).toBe(String(item.nextDisabled));
      fireEvent.click(screen.getByTestId('xuean-segment-prev'));
      fireEvent.click(screen.getByTestId('xuean-segment-next'));
      // aria-disabled 按钮仍可聚焦/点击，必须由 JS 守卫挡住越界方向
      expect(stepSegment).toHaveBeenCalledTimes(1);
      expect(stepSegment).toHaveBeenCalledWith(item.prevDisabled ? 1 : -1);
      unmount();
    }
  });

  it('学生工作区不渲染环节导航按钮', () => {
    render(
      <XueanStudentModeWorkspace
        segment={{ id: 'seg-x', type: 'xuean', title: '自学' }}
        lessonId="les-1"
        classId="cls-1"
        flow={flow as never}
      />,
    );
    expect(screen.queryByTestId('xuean-segment-prev')).toBeNull();
    expect(screen.queryByTestId('xuean-segment-next')).toBeNull();
  });
});
