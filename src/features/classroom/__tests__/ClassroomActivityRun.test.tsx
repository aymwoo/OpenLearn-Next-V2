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
      if (url.includes('/api/lessons/les-a1/activities')) {
        return ok([
          { id: 'act-1', title: '课前调查：复习偏好', type: 'survey', visible: 1 },
          { id: 'act-2', title: '非问卷活动', type: 'reading', visible: 1 },
        ]);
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

  it('只列出 survey 活动，点击后按所选时限发起运行', async () => {
    renderCockpit();
    fireEvent.click(screen.getByRole('button', { name: /发起活动/ }));

    expect(await screen.findByTestId('classroom-activity-run-dialog')).toBeTruthy();
    // 非 survey 活动不进入清单
    expect(screen.queryByText('非问卷活动')).toBeNull();

    fireEvent.click(await screen.findByText('课前调查：复习偏好'));

    await waitFor(() => expect(addToast).toHaveBeenCalledWith('课堂活动已发起', expect.any(String), 'success'));

    const postCall = calls.find((call) => call.url.includes('/activity-runs') && call.init?.method === 'POST');
    expect(postCall).toBeTruthy();
    expect(JSON.parse(String(postCall?.init?.body))).toMatchObject({ activityId: 'act-1', durationSeconds: 300 });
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
