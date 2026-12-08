import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { XueanActivityNavigation } from '../XueanActivityNavigation';

const getLessonActivities = vi.fn();

vi.mock('../../../../services/lessonActivitiesService', () => ({
  getLessonActivities: (...args: unknown[]) => getLessonActivities(...args),
}));

const segments = [
  { id: 'seg-read', title: '预习', type: 'xuean:preview' },
  { id: 'seg-quiz', title: '练习', type: 'xuean:drill' },
];

const activities = [
  { id: 'act-r1', title: '读材料', type: 'reading', order_index: 1, visible: 1, release_at: null },
  { id: 'act-q1', title: '第一题', type: 'quiz', order_index: 2, visible: 1, release_at: null },
  { id: 'act-q2', title: '第二题（草稿）', type: 'quiz', order_index: 3, visible: 0, release_at: null },
  { id: 'act-q3', title: '第三题', type: 'quiz', order_index: 4, visible: 1, release_at: null },
];

beforeEach(() => {
  getLessonActivities.mockResolvedValue({ ok: true, data: activities });
});

afterEach(() => {
  cleanup();
  getLessonActivities.mockReset();
});

describe('XueanActivityNavigation', () => {
  it('位置只按已发布活动计数，未发布活动跳过', async () => {
    render(<XueanActivityNavigation lessonId="les-1" activeActivityId="act-q1" segments={segments} onJump={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('xuean-activity-position').textContent).toContain('2 / 3'));
    expect(screen.getByTestId('xuean-activity-current').textContent).toContain('第一题');
    expect(getLessonActivities).toHaveBeenCalledWith('les-1', { includeHidden: true });
  });

  it('活动显式指派的环节随跳转透传给宿主（IL15Q3）', async () => {
    getLessonActivities.mockResolvedValue({
      ok: true,
      data: [
        {
          id: 'act-explicit',
          title: '预习测验',
          type: 'quiz',
          segment_id: 'seg-read',
          order_index: 1,
          visible: 1,
          release_at: null,
        },
      ],
    });
    const onJump = vi.fn();
    render(<XueanActivityNavigation lessonId="les-1" activeActivityId={null} segments={segments} onJump={onJump} />);

    // 显式归属优先：即使活动 type=quiz，也带上它实际所在的「预习」环节
    fireEvent.click(await screen.findByTestId('xuean-activity-overview'));
    fireEvent.click(await screen.findByTestId('xuean-activity-jump-act-explicit'));
    expect(onJump).toHaveBeenLastCalledWith({ id: 'act-explicit', type: 'quiz', segmentId: 'seg-read' });
  });

  it('上一/下一活动按发布序列移动并带上活动类型', async () => {
    const onJump = vi.fn();
    render(<XueanActivityNavigation lessonId="les-1" activeActivityId="act-q1" segments={segments} onJump={onJump} />);
    await waitFor(() => expect(screen.getByTestId('xuean-activity-position').textContent).toContain('2 / 3'));

    fireEvent.click(screen.getByTestId('xuean-activity-next'));
    expect(onJump).toHaveBeenLastCalledWith({ id: 'act-q3', type: 'quiz' });

    fireEvent.click(screen.getByTestId('xuean-activity-prev'));
    expect(onJump).toHaveBeenLastCalledWith({ id: 'act-r1', type: 'reading' });
  });

  it('边界按钮 aria-disabled，点击不触发跳转', async () => {
    const onJump = vi.fn();
    render(<XueanActivityNavigation lessonId="les-1" activeActivityId="act-r1" segments={segments} onJump={onJump} />);
    await waitFor(() => expect(screen.getByTestId('xuean-activity-position').textContent).toContain('1 / 3'));

    const prev = screen.getByTestId('xuean-activity-prev');
    expect(prev.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(prev);
    expect(onJump).not.toHaveBeenCalled();
  });

  it('总览按环节归类，未发布活动是禁用项', async () => {
    const onJump = vi.fn();
    render(<XueanActivityNavigation lessonId="les-1" activeActivityId="act-q1" segments={segments} onJump={onJump} />);
    await waitFor(() => expect(screen.getByTestId('xuean-activity-position').textContent).toContain('2 / 3'));

    fireEvent.click(screen.getByTestId('xuean-activity-overview'));
    expect(screen.getByText('活动总览')).toBeTruthy();
    expect(screen.getByText('预习')).toBeTruthy();
    expect(screen.getByText('练习')).toBeTruthy();

    const draft = screen.getByTestId('xuean-activity-jump-act-q2') as HTMLButtonElement;
    expect(draft.disabled).toBe(true);
    fireEvent.click(draft);
    expect(onJump).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('xuean-activity-jump-act-q3'));
    expect(onJump).toHaveBeenCalledWith({ id: 'act-q3', type: 'quiz' });
  });

  it('拿不到未发布项时退回可见列表，导航仍然可用', async () => {
    getLessonActivities
      .mockResolvedValueOnce({ ok: false, error: { error: 'Forbidden' } })
      .mockResolvedValueOnce({ ok: true, data: [activities[0]] });
    render(<XueanActivityNavigation lessonId="les-1" activeActivityId="act-r1" segments={segments} onJump={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('xuean-activity-position').textContent).toContain('1 / 1'));
    expect(getLessonActivities).toHaveBeenNthCalledWith(1, 'les-1', { includeHidden: true });
    expect(getLessonActivities).toHaveBeenNthCalledWith(2, 'les-1');
  });
});
