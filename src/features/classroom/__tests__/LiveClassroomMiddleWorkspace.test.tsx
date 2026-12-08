import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { LiveClassroomMiddleWorkspace } from '../LiveClassroomMiddleWorkspace';
import {
  findWhiteboardHostContractViolations,
  type WhiteboardHostProps,
} from '../../whiteboard/host/whiteboard-host-contract';

const whiteboardProps: Record<string, unknown>[] = [];
vi.mock('../../../components/LazyWhiteboard', () => ({
  LazyWhiteboard: (props: Record<string, unknown>) => {
    whiteboardProps.push(props);
    return <div data-testid="lazy-whiteboard" />;
  },
}));

const studentActivityProps = vi.hoisted(() => vi.fn());
vi.mock('../../student/xuean/StudentXueanView', () => ({
  StudentXueanView: (props: Record<string, unknown>) => {
    studentActivityProps(props);
    return (
      <div
        data-testid="student-xuean-view-mock"
        data-readonly={String(props.readOnly)}
        data-followed={String(props.followedActivityId)}
      />
    );
  },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  whiteboardProps.length = 0;
});

function makeProps(overrides: Record<string, unknown> = {}) {
  return {
    selectedLesson: 'lesson-1',
    isLeftSidebarCollapsed: false,
    setIsLeftSidebarCollapsed: vi.fn(),
    middleTab: 'segment_main',
    setMiddleTab: vi.fn(),
    lang: 'zh',
    hasSegmentMainExtension: false,
    currentActiveSegment: { id: 'seg-1', type: 'lecture', title: '导入' },
    studentErrors: [],
    onFinishTeaching: vi.fn(),
    teacherWhiteboardBridge: { canvasProps: {} },
    liveClassSelectedClassId: 'class-1',
    segmentMainFlowController: {},
    onWhiteboardRefresh: vi.fn(),
    whiteboardRef: { current: null },
    restoredCurrentPage: 1,
    onFullscreenSync: vi.fn(),
    elements: [],
    activeSegmentId: 'seg-1',
    onSegmentSync: vi.fn(),
    classroomTools: undefined,
    onExecuteTool: vi.fn(),
    onPagesStateChange: vi.fn(),
    onElementAdd: vi.fn(),
    onElementUpdate: vi.fn(),
    onElementDelete: vi.fn(),
    fetchElements: vi.fn(),
    lessons: [],
    classes: [],
    students: [],
    addToast: vi.fn(),
    compact: true,
    ...overrides,
  } as unknown as ComponentProps<typeof LiveClassroomMiddleWorkspace>;
}

describe('LiveClassroomMiddleWorkspace 环节工作区回退', () => {
  it('当前环节没有匹配的工作区扩展时回退到白板，避免中栏空白', () => {
    const setMiddleTab = vi.fn();
    render(<LiveClassroomMiddleWorkspace {...makeProps({ middleTab: 'segment_main', setMiddleTab })} />);

    expect(screen.getByTestId('lazy-whiteboard')).toBeTruthy();
    expect(setMiddleTab).toHaveBeenCalledWith('whiteboard');
    expect(
      findWhiteboardHostContractViolations(
        'teacher-classroom',
        whiteboardProps.at(-1) as unknown as WhiteboardHostProps,
      ),
    ).toEqual([]);
  });

  it('有匹配扩展时保持环节工作区，不强制切回白板', () => {
    const setMiddleTab = vi.fn();
    render(
      <LiveClassroomMiddleWorkspace
        {...makeProps({ middleTab: 'segment_main', setMiddleTab, hasSegmentMainExtension: true })}
      />,
    );

    expect(screen.queryByTestId('lazy-whiteboard')).toBeNull();
    expect(setMiddleTab).not.toHaveBeenCalled();
  });
});

describe('LiveClassroomMiddleWorkspace 活动内容标签（IL19AU）', () => {
  it('非学案课不显示活动内容标签', () => {
    render(<LiveClassroomMiddleWorkspace {...makeProps({ compact: false, middleTab: 'whiteboard' })} />);

    expect(screen.queryByTestId('teacher-activity-content-tab-btn')).toBeNull();
  });

  it('学案课点击标签请求切换到活动内容', () => {
    const setMiddleTab = vi.fn();
    render(
      <LiveClassroomMiddleWorkspace
        {...makeProps({ compact: false, isXueanLesson: true, middleTab: 'whiteboard', setMiddleTab })}
      />,
    );

    fireEvent.click(screen.getByTestId('teacher-activity-content-tab-btn'));
    expect(setMiddleTab).toHaveBeenCalledWith('activity_content');
  });

  it('活动内容面板复用只读学生视图并跟随左栏活动指针', async () => {
    render(
      <LiveClassroomMiddleWorkspace
        {...makeProps({
          compact: false,
          isXueanLesson: true,
          middleTab: 'activity_content',
          activeActivityId: 'a2',
        })}
      />,
    );

    const view = await screen.findByTestId('student-xuean-view-mock');
    expect(view.getAttribute('data-readonly')).toBe('true');
    expect(view.getAttribute('data-followed')).toBe('a2');
    const props = studentActivityProps.mock.calls.at(-1)?.[0];
    expect(props?.showTitle).toBe(false);
    expect(props?.preview).toBe(true);
  });

  it('切回白板课时活动内容标签回落白板，避免空面板', () => {
    const setMiddleTab = vi.fn();
    render(
      <LiveClassroomMiddleWorkspace
        {...makeProps({ compact: false, isXueanLesson: false, middleTab: 'activity_content', setMiddleTab })}
      />,
    );

    expect(screen.getByTestId('lazy-whiteboard')).toBeTruthy();
    expect(setMiddleTab).toHaveBeenCalledWith('whiteboard');
  });
});
