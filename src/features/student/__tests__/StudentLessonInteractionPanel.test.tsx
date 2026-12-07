import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { Suspense, type ComponentProps } from 'react';
import { StudentLessonInteractionPanel } from '../StudentLessonInteractionPanel';
import { setModePacksEnabledForTests } from '../../classroom/mode-pack';
import {
  findWhiteboardHostContractViolations,
  type WhiteboardHostProps,
} from '../../whiteboard/host/whiteboard-host-contract';
import { presentationStore } from '../../../store/presentationStore';

// 捕获传给白板的 props，用于断言只读跟随模式是否下传
const whiteboardProps: Record<string, unknown>[] = [];
vi.mock('../../../components/LazyWhiteboard', () => ({
  LazyWhiteboard: (props: Record<string, unknown>) => {
    whiteboardProps.push(props);
    return <div data-testid="lazy-whiteboard" />;
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  whiteboardProps.length = 0;
  setModePacksEnabledForTests(null);
});

function makeProps(overrides: Record<string, unknown> = {}) {
  return {
    studentLessonTab: 'whiteboard' as const,
    setStudentLessonTab: vi.fn(),
    isStudentLessonContentCollapsed: false,
    setIsStudentLessonContentCollapsed: vi.fn(),
    lang: 'zh' as const,
    studentFullscreenPanel: 'none' as const,
    setStudentFullscreenPanel: vi.fn(),
    selectedLesson: 'l1',
    elements: [],
    activeRole: 'student' as const,
    activeSegmentId: null,
    setActiveSegmentId: vi.fn(),
    fetchElements: vi.fn(),
    currentVfsParent: null,
    setCurrentVfsParent: vi.fn(),
    vfsNodes: [],
    studentSelectedCourseware: null,
    setStudentSelectedCourseware: vi.fn(),
    activeStudentId: 's1',
    addToast: vi.fn(),
    ...overrides,
  };
}

describe('StudentLessonInteractionPanel', () => {
  it('renders the interactive whiteboard tab label', () => {
    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel {...makeProps()} />
      </Suspense>,
    );
    expect(screen.getByText(/Interactive Whiteboard/)).toBeTruthy();
  });

  it('blocks tab switching and toasts while the class focus is locked', () => {
    const setStudentLessonTab = vi.fn();
    const addToast = vi.fn();
    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel
          {...(makeProps({
            isStudentLocked: true,
            setStudentLessonTab,
            addToast,
          }) as ComponentProps<typeof StudentLessonInteractionPanel>)}
        />
      </Suspense>,
    );

    screen.getByText('Interactive Courseware Viewer').click();
    screen.getByText('作业提交与互评').click();

    expect(setStudentLessonTab).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledTimes(2);
    expect(addToast.mock.calls[0][0]).toContain('全班专注锁定');
  });

  it('allows tab switching when unlocked', () => {
    const setStudentLessonTab = vi.fn();
    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel
          {...(makeProps({ setStudentLessonTab }) as ComponentProps<typeof StudentLessonInteractionPanel>)}
        />
      </Suspense>,
    );

    screen.getByText('Interactive Courseware Viewer').click();
    expect(setStudentLessonTab).toHaveBeenCalledWith('courseware');
  });

  it('passes readOnly to the whiteboard and refuses whiteboard writes while locked', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel
          {...(makeProps({ isStudentLocked: true }) as ComponentProps<typeof StudentLessonInteractionPanel>)}
        />
      </Suspense>,
    );

    expect(whiteboardProps.at(-1)?.readOnly).toBe(true);

    const onElementDelete = whiteboardProps.at(-1)?.onElementDelete as (id: string) => Promise<void>;
    const onClearBoard = whiteboardProps.at(-1)?.onClearBoard as () => Promise<void>;
    await onElementDelete('el-1');
    await onClearBoard();

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('passes readOnly=false to the whiteboard when unlocked', () => {
    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel {...makeProps()} />
      </Suspense>,
    );
    expect(whiteboardProps.at(-1)?.readOnly).toBe(false);
  });

  it('实际下发给白板的 props 满足学生课堂宿主契约', () => {
    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel {...makeProps()} />
      </Suspense>,
    );

    expect(
      findWhiteboardHostContractViolations(
        'student-classroom',
        whiteboardProps.at(-1) as unknown as WhiteboardHostProps,
      ),
    ).toEqual([]);
  });

  it('Mode Pack flag 关闭时展示平行学案 tab', () => {
    setModePacksEnabledForTests(false);
    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel {...makeProps()} />
      </Suspense>,
    );
    expect(screen.getByTestId('student-parallel-xuean-tab')).toBeTruthy();
  });

  it('Mode Pack flag 开启时隐藏平行学案 tab（由 student_main primary 接管）', () => {
    setModePacksEnabledForTests(true);
    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel {...makeProps()} />
      </Suspense>,
    );
    expect(screen.queryByTestId('student-parallel-xuean-tab')).toBeNull();
  });

  describe('Issue #110: answer lock (navigation mode)', () => {
    it('passes readOnly=false to the whiteboard and allows whiteboard writes under answer lock', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
      render(
        <Suspense fallback={null}>
          <StudentLessonInteractionPanel
            {...(makeProps({
              isStudentLocked: true,
              lockMode: 'navigation',
            }) as ComponentProps<typeof StudentLessonInteractionPanel>)}
          />
        </Suspense>,
      );

      // 白板非只读
      expect(whiteboardProps.at(-1)?.readOnly).toBe(false);

      // 白板写入允许通过
      const onElementDelete = whiteboardProps.at(-1)?.onElementDelete as (id: string) => Promise<void>;
      await onElementDelete('el-1');
      expect(fetchSpy).toHaveBeenCalled();
    });

    it('blocks tab switching and toasts with answer lock message', () => {
      const setStudentLessonTab = vi.fn();
      const addToast = vi.fn();
      render(
        <Suspense fallback={null}>
          <StudentLessonInteractionPanel
            {...(makeProps({
              isStudentLocked: true,
              lockMode: 'navigation',
              setStudentLessonTab,
              addToast,
              lang: 'zh',
            }) as ComponentProps<typeof StudentLessonInteractionPanel>)}
          />
        </Suspense>,
      );

      screen.getByText('Interactive Courseware Viewer').click();
      expect(setStudentLessonTab).not.toHaveBeenCalled();
      expect(addToast).toHaveBeenCalledWith('🔒 答题锁定', expect.stringContaining('答题锁定中'), 'warning');
      expect(screen.getByText('✏️ 答题锁定')).toBeTruthy();
    });
  });
});

describe('StudentLessonInteractionPanel · 学生演示', () => {
  afterEach(() => {
    presentationStore.getState().reset();
  });

  it('演示者白板可写、翻页广播开启，并豁免课堂锁定', () => {
    presentationStore.getState().setFromEvent({
      lessonId: 'l1',
      active: true,
      presenter: { studentId: 's1', studentName: '张三' },
      page: 2,
    });

    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel
          {...(makeProps({ isStudentLocked: true }) as ComponentProps<typeof StudentLessonInteractionPanel>)}
        />
      </Suspense>,
    );

    const props = whiteboardProps.at(-1);
    expect(props?.readOnly).toBe(false);
    expect(props?.broadcastPageChanges).toBe(true);
    expect(props?.isPresenter).toBe(true);
    // 演示者不使用跟随页恢复（自己就是广播源）
    expect(props?.initialPage).toBeUndefined();
    // 演示者不能清空 / 重置白板
    expect(props?.onClearBoard).toBeUndefined();
  });

  it('跟随者强制只读，并用演示页作为重挂时的 initialPage', () => {
    presentationStore.getState().setFromEvent({
      lessonId: 'l1',
      active: true,
      presenter: { studentId: 's2', studentName: '李四' },
      page: 3,
    });

    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel
          {...(makeProps({ activeStudentId: 's1' }) as ComponentProps<typeof StudentLessonInteractionPanel>)}
        />
      </Suspense>,
    );

    const props = whiteboardProps.at(-1);
    expect(props?.readOnly).toBe(true);
    expect(props?.isPresenter).toBe(false);
    expect(props?.initialPage).toBe(3);
  });

  it('跟随演示期间本地切 Tab 被拦截', () => {
    presentationStore.getState().setFromEvent({
      lessonId: 'l1',
      active: true,
      presenter: { studentId: 's2', studentName: '李四' },
    });
    const setStudentLessonTab = vi.fn();
    const addToast = vi.fn();

    render(
      <Suspense fallback={null}>
        <StudentLessonInteractionPanel
          {...(makeProps({
            activeStudentId: 's1',
            setStudentLessonTab,
            addToast,
          }) as ComponentProps<typeof StudentLessonInteractionPanel>)}
        />
      </Suspense>,
    );

    screen.getByText('Interactive Courseware Viewer').click();
    expect(setStudentLessonTab).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledWith('跟随演示中', expect.any(String), 'info');
  });
});
