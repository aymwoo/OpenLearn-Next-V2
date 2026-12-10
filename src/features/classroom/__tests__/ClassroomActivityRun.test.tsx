import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { ClassroomInteractiveCockpit } from '../ClassroomInteractiveCockpit';

/**
 * 课堂活动运行（Issue IL1C2T）：Cockpit 发起 / 结束学案 survey 的交互回归。
 */
describe('ClassroomInteractiveCockpit · 课堂活动运行', () => {
  const addToast = vi.fn();
  let activeActivityRun: Record<string, unknown> | null = null;
  let calls: Array<{ url: string; init?: RequestInit }> = [];

  const ok = (payload: unknown): Promise<Response> =>
    Promise.resolve({ ok: true, json: () => Promise.resolve(payload) } as Response);

  beforeEach(() => {
    vi.clearAllMocks();
    activeActivityRun = null;
    calls = [];
    global.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      const method = init?.method ?? 'GET';
      if (url.includes('/activity-runs') && url.endsWith('/finish') && method === 'POST') {
        activeActivityRun = null;
        return ok({ success: true, aggregate: { runId: 'run_1' } });
      }
      if (url.includes('/activity-runs') && method === 'POST') {
        const run = {
          runId: 'run_1',
          activityId: 'xuean:act-1',
          activityTitle: '课前调查：复习偏好',
          participants: 0,
          active: true,
        };
        activeActivityRun = run;
        return ok({ success: true, run });
      }
      if (url.includes('/activity-catalog')) {
        // 阶段 2/3：清单由服务端处理器汇总，前端只渲染 activities + quickInteractions
        return ok({
          activities: [
            {
              activityId: 'xuean:act-1',
              activityType: 'survey',
              title: '课前调查：复习偏好',
              source: 'xuean',
            },
            {
              activityId: 'xuean:act-2',
              activityType: 'discussion',
              title: '讨论：如何减少课堂浪费',
              source: 'xuean',
            },
          ],
          quickInteractions: [],
        });
      }
      if (url.includes('/api/lessons/les-a1/activities')) {
        return ok([]);
      }
      if (url.includes('/api/classroom/sessions/')) {
        return ok({
          hasActiveSession: true,
          stage: 'IN_CLASS_TEACHING',
          activePoll: null,
          activeBuzzer: null,
          activeActivityRun,
        });
      }
      if (url.includes('/api/classroom/stage/')) {
        return ok({
          stage: 'IN_CLASS_TEACHING',
          checkinCode: null,
          activePoll: null,
          activeBuzzer: null,
          pacing: { TOO_FAST: 0, CONFUSED: 0, CLEAR: 0 },
        });
      }
      return ok({});
    }) as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const renderCockpit = () =>
    render(
      <ClassroomInteractiveCockpit
        lessonId="les-a1"
        lessonTitle="物理课"
        classId="cls-a1"
        lang="zh"
        addToast={addToast}
      />,
    );

  it('列出本课全部可发起活动（问卷/讨论），点击后按所选时限发起运行', async () => {
    renderCockpit();
    fireEvent.click(screen.getByRole('button', { name: /发起活动/ }));

    expect(await screen.findByTestId('classroom-activity-run-dialog')).toBeTruthy();
    // 阶段 2 起清单不再只有 survey：讨论也在同一列表里，并带类型标签
    expect(await screen.findByText('讨论：如何减少课堂浪费')).toBeTruthy();
    expect(screen.getByText('讨论')).toBeTruthy();

    fireEvent.click(await screen.findByText('课前调查：复习偏好'));

    await waitFor(() => expect(addToast).toHaveBeenCalledWith('课堂活动已发起', expect.any(String), 'success'));

    const postCall = calls.find((call) => call.url.includes('/activity-runs') && call.init?.method === 'POST');
    expect(postCall).toBeTruthy();
    expect(JSON.parse(String(postCall?.init?.body))).toMatchObject({
      activityId: 'xuean:act-1',
      durationSeconds: 300,
    });
  });

  it('讨论运行中提供「精选上屏」入口，点击后按 postId 调用 curate', async () => {
    activeActivityRun = {
      runId: 'run_7',
      activityId: 'xuean:act-2',
      activityTitle: '讨论：如何减少课堂浪费',
      activityType: 'discussion',
      participants: 5,
      active: true,
    };
    global.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes('/api/lesson-activities/act-2/discussions')) {
        return ok([{ id: 'd-1', content: '先摆好器材再开始', created_at: 1 }]);
      }
      if (url.includes('/curate')) {
        return ok({ success: true, run: { runId: 'run_7' } });
      }
      if (url.includes('/api/classroom/sessions/')) {
        return ok({
          hasActiveSession: true,
          stage: 'IN_CLASS_TEACHING',
          activePoll: null,
          activeBuzzer: null,
          activeActivityRun,
        });
      }
      return ok({});
    }) as typeof fetch;

    renderCockpit();
    fireEvent.click(await screen.findByRole('button', { name: /精选上屏/ }));

    expect(await screen.findByTestId('classroom-curate-dialog')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: '上屏' }));

    await waitFor(() => expect(addToast).toHaveBeenCalledWith('已推上大屏', expect.any(String), 'success'));
    const curateCall = calls.find((call) => call.url.includes('/activity-runs/run_7/curate'));
    expect(curateCall).toBeTruthy();
    expect(JSON.parse(String(curateCall?.init?.body))).toEqual({ postId: 'd-1' });
  });

  it('运行中展示结束按钮，点击后调用 finish 并清除状态', async () => {
    activeActivityRun = {
      runId: 'run_9',
      activityId: 'xuean:act-1',
      activityTitle: '课前调查：复习偏好',
      participants: 2,
      active: true,
    };
    renderCockpit();

    const finishButton = await screen.findByRole('button', { name: /结束活动 \(2人\)/ });
    fireEvent.click(finishButton);

    await waitFor(() => expect(addToast).toHaveBeenCalledWith('活动已结束', expect.any(String), 'info'));
    const finishCall = calls.find((call) => call.url.includes('/activity-runs/run_9/finish'));
    expect(finishCall).toBeTruthy();
  });
});
