// @vitest-environment jsdom
/**
 * CoursewareAnswerDetailsPanel（IL0B15）：重点守住 404 的「部署漂移」语义。
 *
 * 线上出现过前端已带 /answers 接口、后端 dist 仍是旧版的情况：Express 对该路径
 * 直接回 404，面板却显示「逐题明细加载失败：HTTP 404」，教师误以为作答数据丢失。
 * 这里把 404 与其它失败形态分开断言，避免后续改动把它们又合并成一句通用错误。
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CoursewareAnswerDetailsPanel } from '../CoursewareAnswerDetailsPanel';

vi.mock('../../plugin-host/extension-point-renderer', () => ({
  ExtensionPointRenderer: () => null,
}));

const SUMMARY = {
  attemptId: 'attempt-1',
  questions: [
    {
      qid: 'q1',
      kind: 'choice',
      stem: '1 + 1 = ?',
      response: '2',
      label: 'B',
      isCorrect: true,
      score: 1,
      maxScore: 1,
      elapsedMs: 3200,
      changes: 1,
      source: 'answer_detail',
    },
  ],
  total: 1,
  judged: 1,
  correct: 1,
  unknown: 0,
  answered: 1,
};

const ANSWERS_URL = '/api/courseware/attempts/attempt-1/answers';

let fetchMock: ReturnType<typeof vi.fn>;

function respondWith(response: Partial<Response>) {
  fetchMock.mockResolvedValueOnce({ ok: true, ...response } as Response);
}

function renderPanel(lang = 'zh') {
  return render(<CoursewareAnswerDetailsPanel attemptId="attempt-1" coursewareId="cw-1" lang={lang} />);
}

describe('CoursewareAnswerDetailsPanel', () => {
  beforeEach(() => {
    fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: async () => SUMMARY } as Response));
    globalThis.fetch = fetchMock as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('请求 answers 接口并渲染每题作答、判定、耗时与改答次数', async () => {
    renderPanel();

    const row = (await screen.findByText('1 + 1 = ?')).closest('tr');
    expect(row?.textContent).toContain('2（B）');
    expect(row?.textContent).toContain('正确');
    expect(row?.textContent).toContain('3.2s');
    expect(row?.textContent).toContain('1'); // 改答次数
    expect(globalThis.fetch).toHaveBeenCalledWith(ANSWERS_URL);
  });

  it('无逐题数据时显示空态而不是错误态', async () => {
    respondWith({ json: async () => ({ ...SUMMARY, questions: [] }) });
    renderPanel();

    expect(await screen.findByText(/该学生未产生逐题作答数据/)).toBeTruthy();
  });

  it('404 时给出「服务端版本较旧」的友好提示，不把问题说成数据丢失', async () => {
    respondWith({ ok: false, status: 404 });
    renderPanel();

    const hint = await screen.findByText(/服务端可能仍是旧版本/);
    expect(hint.textContent).toContain('请联系管理员确认后重试');
    expect(hint.textContent).toContain('原始轨迹仍可在下方查看');
    expect(screen.queryByText(/逐题明细加载失败：HTTP 404/)).toBeNull();
  });

  it('英文界面同样给出可理解的 404 提示', async () => {
    respondWith({ ok: false, status: 404 });
    renderPanel('en');

    const hint = await screen.findByText(/server may be running an older version/);
    expect(hint.textContent).toContain('raw LMS Bridge events are still shown below');
  });

  it('其它 HTTP 失败仍保留通用状态码提示', async () => {
    respondWith({ ok: false, status: 500 });
    renderPanel();

    expect(await screen.findByText('逐题明细加载失败：HTTP 500')).toBeTruthy();
  });

  it('刷新按钮可重新请求 404 接口', async () => {
    respondWith({ ok: false, status: 404 });
    renderPanel();

    await screen.findByText(/服务端可能仍是旧版本/);
    respondWith({ json: async () => SUMMARY });
    fireEvent.click(screen.getByTitle('刷新'));

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('1 + 1 = ?')).toBeTruthy();
  });
});
