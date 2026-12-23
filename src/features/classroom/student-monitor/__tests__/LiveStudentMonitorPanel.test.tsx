import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { LiveStudentMonitorPanel } from '../LiveStudentMonitorPanel';

afterEach(() => {
  cleanup();
});

function makeProps(overrides: Partial<ComponentProps<typeof LiveStudentMonitorPanel>> = {}) {
  return {
    lang: 'zh',
    selectedLesson: 'lesson-1',
    liveClassSelectedClassId: 'class-1',
    students: [],
    onlineStudentIds: [],
    liveClassAcknowledgedMap: new Map(),
    activeStudentLessons: {},
    liveClassStudentProgress: [],
    timelineSegments: [],
    activeSegmentId: null,
    studentErrors: [],
    hoveredStudentId: null,
    setHoveredStudentId: vi.fn(),
    pinnedStudentId: null,
    setPinnedStudentId: vi.fn(),
    selectedDrawStudentIds: [],
    activeDrawStudentId: null,
    isDrawing: false,
    onRandomPick: vi.fn(),
    addToast: vi.fn(),
    onOverrideSegmentGate: vi.fn(),
    onToggleStudentLock: vi.fn(),
    isFeedCollapsed: true,
    setIsFeedCollapsed: vi.fn(),
    liveClassFeed: [],
    setLiveClassFeed: vi.fn(),
    ...overrides,
  } as ComponentProps<typeof LiveStudentMonitorPanel>;
}

describe('LiveStudentMonitorPanel 折叠', () => {
  it('展开态显示完整面板，收起按钮触发回调', () => {
    const onToggleCollapse = vi.fn();
    render(<LiveStudentMonitorPanel {...makeProps({ isCollapsed: false, onToggleCollapse })} />);

    expect(screen.getByText('学生专注力监控')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '收起学生专注面板' }));
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
  });

  it('收起态只渲染窄条，展开按钮触发回调', () => {
    const onToggleCollapse = vi.fn();
    render(<LiveStudentMonitorPanel {...makeProps({ isCollapsed: true, onToggleCollapse })} />);

    expect(screen.getByTestId('live-student-monitor-collapsed')).toBeTruthy();
    expect(screen.queryByText('学生专注力监控')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开学生专注面板' }));
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
  });
});

/** 单个在线、已进入课堂的学生，进度可指定 —— 用于锁定圆环分档与状态通道。 */
function makeStudentProps(
  progressPercent: number,
  overrides: Partial<ComponentProps<typeof LiveStudentMonitorPanel>> = {},
) {
  return makeProps({
    isCollapsed: false,
    students: [{ id: 's1', name: '张三', email: 's1@example.com', created_at: 0 }],
    onlineStudentIds: ['s1'],
    activeStudentLessons: { s1: 'lesson-1' },
    liveClassStudentProgress: [
      {
        student_id: 's1',
        lesson_id: 'lesson-1',
        lesson_title: '第一课',
        completed: 0,
        progress_percent: progressPercent,
        assigned_at: 0,
      },
    ],
    ...overrides,
  });
}

function renderStudentRing(
  progressPercent: number,
  overrides: Partial<ComponentProps<typeof LiveStudentMonitorPanel>> = {},
) {
  const { container } = render(<LiveStudentMonitorPanel {...makeStudentProps(progressPercent, overrides)} />);
  const ring = container.querySelector('[data-testid="student-progress-ring"]');
  expect(ring).toBeTruthy();
  return { container, ring: ring as SVGElement };
}

describe('LiveStudentMonitorPanel 进度圆环分档', () => {
  it('按进度落到玫瑰 / 琥珀 / 天蓝 / 翠绿四档，含档位边界', () => {
    const cases: { percent: number; tier: string; stroke: string }[] = [
      { percent: 0, tier: 'low', stroke: 'stroke-rose-500' },
      { percent: 10, tier: 'low', stroke: 'stroke-rose-500' },
      { percent: 30, tier: 'mid', stroke: 'stroke-amber-500' },
      { percent: 45, tier: 'mid', stroke: 'stroke-amber-500' },
      { percent: 70, tier: 'high', stroke: 'stroke-sky-500' },
      { percent: 85, tier: 'high', stroke: 'stroke-sky-500' },
      { percent: 100, tier: 'done', stroke: 'stroke-emerald-500' },
    ];

    for (const c of cases) {
      const { ring } = renderStudentRing(c.percent);
      expect(ring.getAttribute('data-progress-tier')).toBe(c.tier);
      expect(ring.getAttribute('class')).toContain(c.stroke);
      expect(ring.getAttribute('class')).not.toContain('stroke-primary-theme');
      cleanup();
    }
  });

  it('0% 仍渲染底环与起点圆点，并保留 aria-label 中的进度', () => {
    const { container } = renderStudentRing(0);

    expect(container.querySelector('[data-testid="student-progress-track"]')).toBeTruthy();
    const dot = container.querySelector('[data-testid="student-progress-start-dot"]');
    expect(dot).toBeTruthy();
    // 起点圆点落在 3 点钟方向，经父级 -rotate-90 后与弧线起点重合（半径 19.5）
    expect(dot?.getAttribute('cx')).toBe('42.5');
    expect(dot?.getAttribute('cy')).toBe('23');
    expect(screen.getByLabelText('学生 张三，学习进度 0%')).toBeTruthy();
  });

  it('进度大于 0 时不渲染起点圆点', () => {
    const { container } = renderStudentRing(10);
    expect(container.querySelector('[data-testid="student-progress-start-dot"]')).toBeNull();
  });

  it('标题文案给出百分比与档位，不依赖颜色也能区分', () => {
    renderStudentRing(45);
    expect(screen.getByTitle('进度 45% · 跟进中')).toBeTruthy();
  });

  it('落后状态只加脉冲，不改写进度档位颜色', () => {
    const { ring } = renderStudentRing(20, {
      timelineSegments: [{ id: 'seg-1' }, { id: 'seg-2' }],
      activeSegmentId: 'seg-2',
    });

    expect(ring.getAttribute('class')).toContain('stroke-rose-500');
    expect(ring.getAttribute('class')).toContain('animate-pulse');
  });

  it('专注锁改用虚线内环保留状态语义，圆环仍是进度色', () => {
    const { container, ring } = renderStudentRing(20, {
      students: [
        {
          id: 's1',
          name: '张三',
          email: 's1@example.com',
          created_at: 0,
          locked_lesson_id: 'lesson-1',
          lock_mode: 'full',
        },
      ],
    });

    expect(ring.getAttribute('class')).toContain('stroke-rose-500');
    expect(ring.getAttribute('class')).toContain('animate-pulse');
    const lockRing = container.querySelector('circle[stroke-dasharray="3 3"]');
    expect(lockRing).toBeTruthy();
    expect(lockRing?.getAttribute('class')).toContain('stroke-rose-500');
  });
});
