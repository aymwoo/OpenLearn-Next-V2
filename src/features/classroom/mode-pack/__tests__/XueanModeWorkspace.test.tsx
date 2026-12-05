import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
});
