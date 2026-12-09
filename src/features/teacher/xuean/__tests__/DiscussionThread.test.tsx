import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

/**
 * DiscussionThread：教师端讨论留言视图（Issue IL1BEQ）。
 * 重点验证「学生发言后教师端看得到」的两条路径：初次回拉 + 实时事件静默刷新。
 */
const getLessonDiscussions = vi.hoisted(() => vi.fn());
const postLessonDiscussion = vi.hoisted(() => vi.fn());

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
  getLessonDiscussions,
  postLessonDiscussion,
}));

import { DiscussionThread } from '../DiscussionThread';
import { LESSON_DISCUSSION_EVENT } from '../../../xuean/live-events';

const post = (overrides: Record<string, unknown> = {}) => ({
  id: 'p1',
  activity_id: 'a1',
  author_id: 's1',
  author_name: '小明',
  content: '我的观点',
  parent_id: null,
  created_at: 1_700_000_000_000,
  ...overrides,
});

describe('DiscussionThread — 教师端讨论留言', () => {
  beforeEach(() => {
    getLessonDiscussions.mockResolvedValue({ ok: true, data: [post()] });
    postLessonDiscussion.mockResolvedValue({ ok: true, data: post({ id: 'p2', content: '教师的回应' }) });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    socketMock.handlers.clear();
    socketMock.emitted.length = 0;
  });

  it('挂载即回拉留言、展示讨论话题，并订阅课节教师房间', async () => {
    render(
      <DiscussionThread
        activityId="a1"
        lessonId="lesson-1"
        configJson={JSON.stringify({ prompt: '你如何看待人工智能进课堂？' })}
      />,
    );

    expect(await screen.findByText('我的观点')).toBeTruthy();
    expect(screen.getByText('你如何看待人工智能进课堂？')).toBeTruthy();
    expect(getLessonDiscussions).toHaveBeenCalledWith('a1');
    expect(socketMock.emitted).toContainEqual({ event: 'join-room', payload: 'lesson-staff-lesson-1' });
    expect(socketMock.handlers.has(LESSON_DISCUSSION_EVENT)).toBe(true);
  });

  it('收到同活动的留言事件后静默刷新，出现新帖', async () => {
    render(<DiscussionThread activityId="a1" lessonId="lesson-1" />);
    expect(await screen.findByText('我的观点')).toBeTruthy();
    expect(getLessonDiscussions).toHaveBeenCalledTimes(1);

    getLessonDiscussions.mockResolvedValue({
      ok: true,
      data: [post(), post({ id: 'p2', content: '刚到的留言', parent_id: 'p1' })],
    });
    socketMock.handlers.get(LESSON_DISCUSSION_EVENT)!({ lessonId: 'lesson-1', activityId: 'a1' });

    expect(await screen.findByText('刚到的留言')).toBeTruthy();
    expect(getLessonDiscussions).toHaveBeenCalledTimes(2);
  });

  it('别的活动的留言事件不触发回拉', async () => {
    render(<DiscussionThread activityId="a1" lessonId="lesson-1" />);
    expect(await screen.findByText('我的观点')).toBeTruthy();

    socketMock.handlers.get(LESSON_DISCUSSION_EVENT)!({ lessonId: 'lesson-1', activityId: 'a2' });
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(getLessonDiscussions).toHaveBeenCalledTimes(1);
  });

  it('教师可以以教师身份回帖，并重新拉取列表', async () => {
    render(<DiscussionThread activityId="a1" lessonId="lesson-1" />);
    expect(await screen.findByText('我的观点')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('教师讨论回复'), { target: { value: '这个角度很好' } });
    fireEvent.click(screen.getByText('发布发言'));

    await waitFor(() =>
      expect(postLessonDiscussion).toHaveBeenCalledWith('a1', { content: '这个角度很好', parentId: null }),
    );
    await waitFor(() => expect(getLessonDiscussions).toHaveBeenCalledTimes(2));
  });

  it('关闭允许回复时只读展示留言，不出现回复入口', async () => {
    render(
      <DiscussionThread
        activityId="a1"
        lessonId="lesson-1"
        configJson={JSON.stringify({ prompt: '课堂讨论', allowReplies: false })}
      />,
    );

    expect(await screen.findByText('我的观点')).toBeTruthy();
    expect(screen.queryByLabelText('教师讨论回复')).toBeNull();
    expect(screen.queryByText('回复')).toBeNull();
  });
});
