/**
 * XueanActivitiesPanel：插件活动类型合并、试题引用试卷、活动拖拽排序。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { XueanActivitiesPanel } from '../XueanActivitiesPanel';

const assessmentList = vi.hoisted(() => vi.fn());

vi.mock('../../../../context/AppDataContext', () => ({
  useOptionalAppData: () => ({
    selectedLesson: 'lesson-1',
    timelineSegments: [
      { id: 'seg-1', title: '导学' },
      { id: 'seg-2', title: '练习' },
    ],
  }),
}));

vi.mock('../../../assessment/api', () => ({
  assessmentApi: { list: assessmentList },
}));

type Row = {
  id: string;
  lesson_id: string;
  order_index: number;
  type: string;
  title: string;
  config_json: string | null;
  required: number;
  visible: number;
  peer_review: number;
  group_mode: string;
  submission_type: string | null;
  rubric_json: string | null;
  release_at: number | null;
  due_at: number | null;
  created_at: number;
  updated_at: number;
};

function row(id: string, order: number, title: string, type = 'reading'): Row {
  return {
    id,
    lesson_id: 'lesson-1',
    order_index: order,
    type,
    title,
    config_json: null,
    required: 1,
    visible: 1,
    peer_review: 0,
    group_mode: 'none',
    submission_type: null,
    rubric_json: null,
    release_at: null,
    due_at: null,
    created_at: 1,
    updated_at: 1,
  };
}

function response(body: unknown, ok = true) {
  return Promise.resolve({ ok, json: async () => body } as Response);
}

describe('XueanActivitiesPanel', () => {
  const state = {
    activities: [] as Row[],
    assessmentBodies: [] as Array<Record<string, unknown>>,
    createBodies: [] as Array<Record<string, unknown>>,
    reordered: [] as string[][],
    openStateBodies: [] as Array<Record<string, unknown>>,
  };

  beforeEach(() => {
    state.activities = [];
    state.assessmentBodies = [];
    state.createBodies = [];
    state.reordered = [];
    state.openStateBodies = [];
    assessmentList.mockReset().mockResolvedValue({ items: [] });
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/api/lessons/lesson-1/activities' && method === 'GET') return response(state.activities);
      if (url === '/api/lessons/lesson-1/activities' && method === 'POST') {
        state.createBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return response(row('act-new', 0, '新活动', 'reading'));
      }
      if (url === '/api/xuean/activity-types') {
        return response([
          { id: 'reading', label: '阅读任务', source: 'builtin' },
          { id: '@acme/lab:experiment', label: '虚拟实验', source: 'plugin' },
        ]);
      }
      if (url === '/api/lessons/lesson-1/linked-classes') return response([{ id: 'class-1', name: '高一(1)班' }]);
      if (url === '/api/lessons/lesson-1/activities/assessment') {
        state.assessmentBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return response({ success: true, activity: row('act-quiz', 0, '随堂测', 'quiz') });
      }
      if (url === '/api/lessons/lesson-1/activities/reorder') {
        state.reordered.push((JSON.parse(String(init?.body ?? '{}')).ids ?? []) as string[]);
        return response([]);
      }
      if (url === '/api/classroom/sessions/lesson-1/open-state' && method === 'GET') {
        return response({ success: true, openState: { segments: {}, activities: {} } });
      }
      if (url === '/api/classroom/sessions/lesson-1/open-state' && method === 'POST') {
        state.openStateBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return response({ success: true, openState: { segments: {}, activities: {} } });
      }
      if (url === '/api/classroom/sessions/lesson-1/open-state/reset' && method === 'POST') {
        state.openStateBodies.push({ kind: 'reset' });
        return response({ success: true, openState: { segments: {}, activities: {} } });
      }
      if (url === '/api/classroom/sessions/lesson-1/open-state/bulk' && method === 'POST') {
        state.openStateBodies.push({ kind: 'bulk', ...JSON.parse(String(init?.body ?? '{}')) });
        return response({ success: true, openState: { segments: {}, activities: {} } });
      }
      return response({ error: 'unexpected' }, false);
    }) as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('合并插件声明的活动类型并在选中时渲染插件编辑器回退', async () => {
    render(<XueanActivitiesPanel />);
    await screen.findByText('还没有活动');

    fireEvent.click(screen.getByRole('button', { name: '+ 新增活动' }));
    expect(await screen.findByRole('option', { name: '虚拟实验' })).toBeTruthy();

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '@acme/lab:experiment' } });
    expect(await screen.findByText('插件未加载，暂时只能编辑下方的通用字段。')).toBeTruthy();
  });

  it('试题活动提交引用试卷的原子接口', async () => {
    assessmentList.mockResolvedValue({
      items: [{ id: 'a1', title: '单元测验', status: 'published', itemCount: 5 }],
    });

    render(<XueanActivitiesPanel />);
    await screen.findByText('还没有活动');

    fireEvent.click(screen.getByRole('button', { name: '+ 新增活动' }));
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'quiz' } });

    expect(await screen.findByRole('option', { name: /单元测验 · published · 5 题/ })).toBeTruthy();
    expect(await screen.findByRole('option', { name: '高一(1)班' })).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('例如：阅读第 3 章'), { target: { value: '随堂测' } });
    // combobox 顺序：活动类型(0) / 归属环节(1) / 试卷(2) / 班级(3)
    fireEvent.change(screen.getAllByRole('combobox')[2], { target: { value: 'a1' } });
    fireEvent.change(screen.getAllByRole('combobox')[3], { target: { value: 'class-1' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(state.assessmentBodies).toHaveLength(1));
    expect(state.assessmentBodies[0]).toEqual({
      assessmentId: 'a1',
      classId: 'class-1',
      title: '随堂测',
      required: true,
      visible: true,
      segmentId: null,
    });
  });

  it('阅读活动保存类型专属配置', async () => {
    render(<XueanActivitiesPanel />);
    await screen.findByText('还没有活动');

    fireEvent.click(screen.getByRole('button', { name: '+ 新增活动' }));
    fireEvent.change(screen.getByPlaceholderText('例如：阅读第 3 章'), { target: { value: '阅读第一章' } });
    fireEvent.change(screen.getByLabelText('阅读内容'), { target: { value: '第一章正文' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(state.createBodies).toHaveLength(1));
    expect(state.createBodies[0]).toMatchObject({
      type: 'reading',
      title: '阅读第一章',
      config: { content: '第一章正文' },
    });
  });

  it('新增活动时可显式指派教学环节', async () => {
    render(<XueanActivitiesPanel />);
    await screen.findByText('还没有活动');

    fireEvent.click(screen.getByRole('button', { name: '+ 新增活动' }));
    fireEvent.change(screen.getByPlaceholderText('例如：阅读第 3 章'), { target: { value: '导学材料' } });
    fireEvent.change(screen.getByRole('combobox', { name: '归属教学环节（可选）' }), {
      target: { value: 'seg-2' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(state.createBodies).toHaveLength(1));
    expect(state.createBodies[0]).toMatchObject({
      type: 'reading',
      title: '导学材料',
      segmentId: 'seg-2',
    });
  });

  it('拖拽活动时提交新的 id 顺序，且不再渲染上下箭头', async () => {
    state.activities = [row('a1', 0, '阅读材料'), row('a2', 1, '作品提交', 'submission')];

    render(<XueanActivitiesPanel />);
    await screen.findByText('阅读材料');

    expect(screen.queryByRole('button', { name: '上移' })).toBeNull();
    expect(screen.queryByRole('button', { name: '下移' })).toBeNull();

    const firstCard = screen.getByText('阅读材料').closest('[draggable="true"]') as HTMLElement;
    // 「作品提交」同时是活动标题和类型标签，取标题（<p>）所在的卡片。
    const secondTitle = screen.getAllByText('作品提交').find((el) => el.tagName === 'P') as HTMLElement;
    const secondCard = secondTitle.closest('[draggable="true"]') as HTMLElement;
    const dataTransfer = {
      effectAllowed: 'move',
      dropEffect: 'move',
      setData: vi.fn(),
      getData: vi.fn(),
    };

    fireEvent.dragStart(firstCard, { dataTransfer });
    fireEvent.dragOver(secondCard, { dataTransfer });
    fireEvent.drop(secondCard, { dataTransfer });

    await waitFor(() => expect(state.reordered).toHaveLength(1));
    expect(state.reordered[0]).toEqual(['a2', 'a1']);
  });

  it('恢复跟随按钮调用 reset 端点，活动卡片提供三态切换', async () => {
    state.activities = [row('act-1', 0, '导学任务')];
    render(<XueanActivitiesPanel />);
    await screen.findByText('导学任务');

    fireEvent.click(screen.getByRole('button', { name: /恢复跟随|Reset to follow/ }));
    await waitFor(() => expect(state.openStateBodies.some((body) => body.kind === 'reset')).toBe(true));

    const select = screen.getByRole('combobox', { name: /导学任务/ });
    fireEvent.change(select, { target: { value: 'closed' } });
    await waitFor(() =>
      expect(state.openStateBodies.some((body) => body.id === 'act-1' && body.state === 'closed')).toBe(true),
    );
  });
});
