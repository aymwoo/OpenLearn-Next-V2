/**
 * StudentXueanView：插件活动分发、试题活动内嵌作答。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor, act } from '@testing-library/react';
import { StudentXueanView } from '../StudentXueanView';
import { PluginHostProvider } from '../../../../plugin-host/plugin-host-context';
import type { FrontendPluginHost } from '../../../../plugin-host/plugin-host';

const getXuean = vi.hoisted(() => vi.fn());

const socketMock = vi.hoisted(() => {
  type MockHandler = (payload: unknown) => void;
  const handlers = new Map<string, MockHandler>();
  return {
    handlers,
    socket: {
      emit: () => {},
      on: (event: string, handler: MockHandler) => {
        handlers.set(event, handler);
      },
      off: (event: string) => {
        handlers.delete(event);
      },
    },
  };
});

const surfaceHostProps = vi.hoisted(() => vi.fn());
const coursewareHostProps = vi.hoisted(() => vi.fn());

vi.mock('../../../learning-surface/LearningSurfaceHost', () => ({
  LearningSurfaceHost: (props: { surfaceId: string; preview?: boolean }) => {
    surfaceHostProps(props);
    return <div data-testid="surface-host" data-preview={String(props.preview)} />;
  },
}));

vi.mock('../../../courseware/CoursewareHost', () => ({
  CoursewareHost: (props: { source: { coursewareUuid?: string }; elementId?: string; overlay?: unknown }) => {
    coursewareHostProps(props);
    return (
      <div
        data-testid="courseware-host"
        data-courseware={props.source.coursewareUuid ?? ''}
        data-element={props.elementId ?? ''}
      />
    );
  },
}));

vi.mock('../../../../services/socket-service', () => ({
  onSocketInstance: (listener: (socket: unknown) => void) => {
    listener(socketMock.socket);
    return () => {};
  },
}));

vi.mock('../../../../services/lessonActivitiesService.js', () => ({
  getXuean,
  postActivityProgress: vi.fn(),
}));

vi.mock('../AssessmentActivityCard', () => ({
  AssessmentActivityCard: ({ activity }: { activity: { title: string } }) => (
    <div data-testid="quiz-card">{activity.title}</div>
  ),
}));

vi.mock('../../../../plugin-host/extension-point-renderer', () => ({
  ExtensionPointRenderer: (props: {
    slot: string;
    slotProps?: {
      activityType?: string;
      activity?: { id: string };
      progress?: { status: string } | null;
      studentId?: string | null;
      classId?: string | null;
    };
  }) => (
    <div
      data-testid="plugin-activity-slot"
      data-slot={props.slot}
      data-activity-type={props.slotProps?.activityType}
      data-activity-id={props.slotProps?.activity?.id}
      data-progress-status={props.slotProps?.progress?.status ?? 'none'}
      data-student-id={props.slotProps?.studentId ?? 'none'}
      data-class-id={props.slotProps?.classId ?? 'none'}
    />
  ),
}));

const baseActivity = {
  lesson_id: 'lesson-1',
  order_index: 0,
  required: 1,
  visible: 1,
  config_json: null,
  surface_id: null,
};

describe('StudentXueanView', () => {
  /**
   * Issue IL1BFS：课堂广播（门禁 / 开放状态 / 催办）可能连发多条，
   * 每条都触发一次 getXuean 会造成并发请求风暴，学生端视觉上就是整页闪动。
   */
  it('门禁广播连发时合并为一次刷新（IL1BFS）', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: { lessonId: 'lesson-1', blocks: [], activities: [], progressByActivity: {} },
    });

    render(<StudentXueanView lessonId="lesson-1" />);
    await waitFor(() => expect(getXuean).toHaveBeenCalledTimes(1));

    act(() => {
      for (let i = 0; i < 3; i += 1) window.dispatchEvent(new CustomEvent('openlearn:segment-gate-changed'));
    });

    // 三条广播只产生「一次首发 + 一次尾随刷新」，而不是三次并发请求。
    await waitFor(() => expect(getXuean).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(getXuean).toHaveBeenCalledTimes(3);
  });

  beforeEach(() => {
    getXuean.mockReset();
    surfaceHostProps.mockClear();
    coursewareHostProps.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    socketMock.handlers.clear();
  });

  it('学案首页块渲染简介与背景图', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [
          {
            id: 'b1',
            lesson_id: 'lesson-1',
            block_type: 'xuean_home',
            order_index: 0,
            content_json: JSON.stringify({ intro: '欢迎来到本课', backgroundImage: '/api/files/cover-1' }),
            surface_id: null,
          },
        ],
        activities: [],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);

    expect(await screen.findByText('欢迎来到本课')).toBeTruthy();
    const hero = screen.getByText('欢迎来到本课').parentElement as HTMLElement;
    expect(hero.style.backgroundImage).toContain('/api/files/cover-1');
  });

  it('顶部活动导航列出全部活动并可切换中间内容', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [
          { ...baseActivity, id: 'a1', type: 'reading', title: '活动一', order_index: 0 },
          { ...baseActivity, id: 'a2', type: 'reading', title: '活动二', order_index: 1 },
        ],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);

    expect(await screen.findByRole('tab', { name: /1\. 活动一/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /2\. 活动二/ })).toBeTruthy();
    expect(screen.getByLabelText('活动 1：活动一')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /2\. 活动二/ }));

    expect(await screen.findByLabelText('活动 2：活动二')).toBeTruthy();
    expect(screen.queryByLabelText('活动 1：活动一')).toBeNull();
  });

  it('跟随教师活动：指针变化自动切换，手动偏离只提示不强制拉回', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [
          { ...baseActivity, id: 'a1', type: 'reading', title: '活动一', order_index: 0 },
          { ...baseActivity, id: 'a2', type: 'reading', title: '活动二', order_index: 1 },
          { ...baseActivity, id: 'a3', type: 'reading', title: '活动三', order_index: 2 },
        ],
        progressByActivity: {},
      },
    });

    const { rerender } = render(<StudentXueanView lessonId="lesson-1" followedActivityId="a2" />);
    // 初次进课：直接落到教师当前活动
    expect(await screen.findByLabelText('活动 2：活动二')).toBeTruthy();
    expect(screen.queryByTestId('xuean-follow-activity-banner')).toBeNull();

    // 学生手动回看第一个活动：不强制拉回，只给提示
    fireEvent.click(screen.getByRole('tab', { name: /1\. 活动一/ }));
    expect(await screen.findByLabelText('活动 1：活动一')).toBeTruthy();
    const banner = screen.getByTestId('xuean-follow-activity-banner');
    expect(within(banner).getByText('活动二')).toBeTruthy();

    // 教师又切到第三个活动：指针变化 → 自动跟随
    rerender(<StudentXueanView lessonId="lesson-1" followedActivityId="a3" />);
    expect(await screen.findByLabelText('活动 3：活动三')).toBeTruthy();
    expect(screen.queryByTestId('xuean-follow-activity-banner')).toBeNull();
  });

  it('教师关闭当前活动时回退到最近的未关闭活动', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [
          { ...baseActivity, id: 'a1', type: 'reading', title: '活动一', order_index: 0 },
          { ...baseActivity, id: 'a3', type: 'reading', title: '活动三', order_index: 2 },
        ],
        progressByActivity: {},
        // a2 被教师关闭，服务端已过滤内容但仍返回完整 id 顺序供回退定位
        allActivityIds: ['a1', 'a2', 'a3'],
      },
    });

    render(<StudentXueanView lessonId="lesson-1" followedActivityId="a2" />);

    // a2 被关闭：按有序列表向前回退到最近的未关闭活动 a1，且被关闭的 a2 不再出现
    expect(await screen.findByLabelText('活动 1：活动一')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /活动二/ })).toBeNull();
  });

  it('插件活动交给 xuean.activity.student 槽位渲染', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [{ ...baseActivity, id: 'a1', type: '@acme/lab:experiment', title: '虚拟实验' }],
        progressByActivity: {},
      },
    });

    // 插件活动同样要有学生附加区（与内置活动保持一致）——附加区只在确有插件贡献时渲染
    const host = {
      getExtensions: (slot: string) =>
        slot === 'xuean.activity.student.addon'
          ? [{ id: 'ext-addon', pluginId: 'acme', slotProps: {}, component: () => null }]
          : [],
    } as unknown as FrontendPluginHost;
    render(
      <PluginHostProvider host={host}>
        <StudentXueanView lessonId="lesson-1" lessonTitle="探究课" />
      </PluginHostProvider>,
    );

    expect(await screen.findByLabelText('活动 1：虚拟实验')).toBeTruthy();
    const slots = screen.getAllByTestId('plugin-activity-slot');
    const slot = slots.find((el) => el.getAttribute('data-slot') === 'xuean.activity.student')!;
    expect(slot.getAttribute('data-activity-type')).toBe('@acme/lab:experiment');
    expect(slot.getAttribute('data-activity-id')).toBe('a1');
    expect(slots.some((el) => el.getAttribute('data-slot') === 'xuean.activity.student.addon')).toBe(true);
  });

  it('插件活动主槽收到进度与学生身份上下文', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [{ ...baseActivity, id: 'a1', type: '@acme/lab:experiment', title: '虚拟实验' }],
        progressByActivity: {
          a1: {
            id: 'p1',
            activity_id: 'a1',
            student_id: 'stu-7',
            status: 'in_progress',
            progress_percent: 40,
          },
        },
      },
    });

    render(
      <PluginHostProvider host={{ getExtensions: () => [] } as unknown as FrontendPluginHost}>
        <StudentXueanView lessonId="lesson-1" classId="cls-9" studentId="stu-7" />
      </PluginHostProvider>,
    );

    expect(await screen.findByLabelText('活动 1：虚拟实验')).toBeTruthy();
    const slot = screen
      .getAllByTestId('plugin-activity-slot')
      .find((el) => el.getAttribute('data-slot') === 'xuean.activity.student')!;
    // 插件主视图此前拿不到进度/学生/班级，只能自己再请求一次接口
    expect(slot.getAttribute('data-progress-status')).toBe('in_progress');
    expect(slot.getAttribute('data-student-id')).toBe('stu-7');
    expect(slot.getAttribute('data-class-id')).toBe('cls-9');
  });

  it('没有插件贡献附加区时不再输出空的 addon 分隔块', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [{ ...baseActivity, id: 'a1', type: 'reading', title: '预习导读' }],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);

    expect(await screen.findByLabelText('活动 1：预习导读')).toBeTruthy();
    const slots = screen.getAllByTestId('plugin-activity-slot');
    expect(slots.some((el) => el.getAttribute('data-slot') === 'xuean.activity.student.addon')).toBe(false);
  });

  it('绑定 assignment 的试题活动渲染内嵌作答卡片', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [
          {
            ...baseActivity,
            id: 'a2',
            type: 'quiz',
            title: '单元测验',
            config_json: JSON.stringify({ assignmentId: 'asg-1', assessmentId: 'asm-1', classId: 'c1' }),
          },
        ],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);

    expect(await screen.findByTestId('quiz-card')).toBeTruthy();
    expect(screen.getByLabelText('活动 1：单元测验')).toBeTruthy();
  });

  it('未绑定 assignment 的试题活动回退为普通活动卡片', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [{ ...baseActivity, id: 'a3', type: 'quiz', title: '待绑定测验', config_json: '{}' }],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);

    expect(await screen.findByLabelText('活动 1：待绑定测验')).toBeTruthy();
    expect(screen.queryByTestId('quiz-card')).toBeNull();
    // 学案活动不再提供手动「开始 / 提交」，提交由活动内部功能完成。
    expect(screen.queryByRole('button', { name: '开始' })).toBeNull();
    expect(screen.queryByRole('button', { name: '提交' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重新提交' })).toBeNull();
  });

  it('导读栏展示学习目标 / 重难点条目与只读活动进度', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [
          {
            id: 'b1',
            lesson_id: 'lesson-1',
            block_type: 'learning_goals',
            order_index: 0,
            content_json: JSON.stringify({ goals: ['掌握分数的意义', '会用分数表示部分与整体'] }),
            surface_id: null,
          },
          {
            id: 'b2',
            lesson_id: 'lesson-1',
            block_type: 'key_points',
            order_index: 1,
            content_json: JSON.stringify(['真分数与假分数的区别']),
            surface_id: null,
          },
        ],
        activities: [
          { ...baseActivity, id: 'a1', type: 'reading', title: '预习导读', order_index: 0 },
          { ...baseActivity, id: 'a2', type: 'reading', title: '学案研读', order_index: 1 },
        ],
        progressByActivity: {
          a1: {
            activity_id: 'a1',
            student_id: 's1',
            status: 'submitted',
            progress_percent: 100,
            verified: 1,
            score: null,
          },
        },
      },
    });

    render(<StudentXueanView lessonId="lesson-1" lessonTitle="预习导读" />);

    const rail = await screen.findByRole('complementary', { name: '学案导读' });
    expect(within(rail).getByText('学习目标')).toBeTruthy();
    expect(within(rail).getByText('掌握分数的意义')).toBeTruthy();
    expect(within(rail).getByText('真分数与假分数的区别')).toBeTruthy();
    // 活动进度只读展示，与状态文案一致
    expect(within(rail).getByText('已提交')).toBeTruthy();
    expect(within(rail).queryByRole('button')).toBeNull();
    // 顶部细进度条已换成圆环，但进度语义仍可被读屏获取
    expect(screen.getByRole('progressbar', { name: '学案活动完成进度' }).getAttribute('aria-valuenow')).toBe('1');
  });

  it('阅读活动没有材料时给出空态引导而不是一行灰字', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [{ ...baseActivity, id: 'a1', type: 'reading', title: '预习导读', config_json: null }],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);

    expect(await screen.findByText('本环节还没有阅读材料')).toBeTruthy();
    expect(screen.getByRole('button', { name: '标记为已读' })).toBeTruthy();
  });

  it('收到本课节催办事件后重新拉取学案（催办角标的数据来源）', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [{ ...baseActivity, id: 'a1', type: 'reading', title: '预习导读' }],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);
    expect(await screen.findByLabelText('活动 1：预习导读')).toBeTruthy();
    expect(getXuean).toHaveBeenCalledTimes(1);

    socketMock.handlers.get('activity-nudged')!({ lessonId: 'lesson-1', studentId: 'stu-1' });

    await waitFor(() => expect(getXuean).toHaveBeenCalledTimes(2));
  });

  it('别的课节的催办事件不触发重拉', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [{ ...baseActivity, id: 'a1', type: 'reading', title: '预习导读' }],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);
    expect(await screen.findByLabelText('活动 1：预习导读')).toBeTruthy();

    socketMock.handlers.get('activity-nudged')!({ lessonId: 'lesson-2' });
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(getXuean).toHaveBeenCalledTimes(1);
  });

  it('preview 透传到学案首页块与活动的 Surface 宿主', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [
          {
            id: 'sb-1',
            lesson_id: 'lesson-1',
            block_type: 'interactive_courseware',
            order_index: 0,
            content_json: JSON.stringify({ coursewareUuid: 'cw-1' }),
            surface_id: 'surf-block',
          },
        ],
        activities: [
          { ...baseActivity, id: 'a1', type: 'reading', title: '互动课件活动', surface_id: 'surf-activity' },
        ],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" preview />);

    // 默认展示第一个活动，活动绑定的 Surface 应拿到 preview。
    expect(await screen.findByTestId('surface-host')).toBeTruthy();

    // 首页块与活动分属两个 tab，切到「学案首页」再验证块的 Surface。
    fireEvent.click(screen.getByRole('tab', { name: '学案首页' }));
    expect(await screen.findAllByTestId('surface-host')).toHaveLength(1);
    expect(surfaceHostProps.mock.calls.every(([props]) => props.preview === true)).toBe(true);
  });

  it('未迁移的互动课件块回退 CoursewareHost 而不是属性列表', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [
          {
            id: 'sb-legacy',
            lesson_id: 'lesson-1',
            block_type: 'interactive_courseware',
            order_index: 0,
            content_json: JSON.stringify({ coursewareUuid: 'cw-legacy', title: '旧课件' }),
            surface_id: null,
          },
        ],
        activities: [],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);

    const host = await screen.findByTestId('courseware-host');
    expect(host.getAttribute('data-courseware')).toBe('cw-legacy');
    expect(host.getAttribute('data-element')).toBe('sb-legacy');
    expect(coursewareHostProps.mock.calls[0]?.[0]?.overlay).toBeTruthy();
    expect(surfaceHostProps).not.toHaveBeenCalled();
  });

  it('学案顶栏层级低于应用头部，不与头像菜单抢 z（IL18D4）', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        lessonId: 'lesson-1',
        blocks: [],
        activities: [],
        progressByActivity: {},
      },
    });

    render(<StudentXueanView lessonId="lesson-1" />);

    const topbar = await screen.findByTestId('student-xuean-topbar');
    // AppHeader 是 relative z-20；学案顶栏若也用 z-20 会因 DOM 更靠后压住头像菜单
    expect(topbar.className).not.toMatch(/\bz-20\b/);
    expect(topbar.className).toContain('z-10');
  });
});

describe('StudentXueanView 只读展示（IL19AU）', () => {
  const readOnlyData = {
    lessonId: 'lesson-1',
    blocks: [],
    activities: [
      { ...baseActivity, id: 'a1', type: 'reading', title: '活动一', order_index: 0 },
      { ...baseActivity, id: 'a2', type: 'reading', title: '活动二', order_index: 1 },
      { ...baseActivity, id: 'a3', type: 'reading', title: '活动三', order_index: 2 },
    ],
    progressByActivity: {},
    allActivityIds: ['a1', 'a2', 'a3'],
  };

  beforeEach(() => {
    getXuean.mockResolvedValue({ ok: true, data: readOnlyData });
  });

  it('严格跟随教师指针，隐藏导航/进度/导读/翻页与提交入口', async () => {
    render(<StudentXueanView lessonId="lesson-1" readOnly followedActivityId="a2" />);

    const content = await screen.findByTestId('xuean-readonly-activity');
    expect(within(content).getByText('活动二')).toBeTruthy();
    expect(screen.getByLabelText('活动 2：活动二')).toBeTruthy();
    expect(screen.queryByTestId('student-xuean-topbar')).toBeNull();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.queryByTestId('xuean-follow-activity-banner')).toBeNull();
    expect(screen.queryByLabelText('学案导读')).toBeNull();
    expect(screen.queryByRole('button', { name: /上一活动/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /下一活动/ })).toBeNull();
    // 内置卡片不提供提交 / 标记入口，学生端默认行为不受影响。
    expect(screen.queryByRole('button', { name: /标记为已读/ })).toBeNull();
  });

  it('指针变化时展示内容同步切换', async () => {
    const { rerender } = render(<StudentXueanView lessonId="lesson-1" readOnly followedActivityId="a1" />);
    expect(await screen.findByLabelText('活动 1：活动一')).toBeTruthy();

    rerender(<StudentXueanView lessonId="lesson-1" readOnly followedActivityId="a3" />);
    expect(await screen.findByLabelText('活动 3：活动三')).toBeTruthy();
    expect(screen.queryByLabelText('活动 1：活动一')).toBeNull();
  });

  it('指针指向被关闭的活动时回退最近可见活动', async () => {
    getXuean.mockResolvedValue({
      ok: true,
      data: {
        ...readOnlyData,
        activities: readOnlyData.activities.filter((activity) => activity.id !== 'a3'),
      },
    });

    render(<StudentXueanView lessonId="lesson-1" readOnly followedActivityId="a3" />);

    expect(await screen.findByLabelText('活动 2：活动二')).toBeTruthy();
  });

  it('不传 readOnly 时保留学生端导航（回归）', async () => {
    render(<StudentXueanView lessonId="lesson-1" followedActivityId="a1" />);

    expect(await screen.findByRole('tab', { name: /1\. 活动一/ })).toBeTruthy();
    expect(screen.getByTestId('student-xuean-topbar')).toBeTruthy();
  });
});
