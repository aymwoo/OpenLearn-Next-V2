import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { StageActivityRunCard } from '../StageRealDataCards';
import type { StageActivityRun } from '../useStageDisplayFeed';

const run: StageActivityRun = {
  runId: 'run_1',
  activityId: 'xuean:act-1',
  activityTitle: '课前调查：复习偏好',
  activityType: 'survey',
  startedAt: 1,
  endsAt: null,
  expired: false,
  active: true,
  participants: 3,
  completed: 2,
  totalStudents: 10,
  questions: [
    {
      id: 'q1',
      title: '你更喜欢哪种复习方式？',
      type: 'single',
      options: ['看视频', '刷题'],
      distribution: { 看视频: 2, 刷题: 1 },
    },
    { id: 'q2', title: '给老师的建议', type: 'text', options: [], answered: 1 },
  ],
};

describe('StageActivityRunCard（Issue IL1C2T）', () => {
  afterEach(() => cleanup());

  it('渲染活动标题、参与人数与选择题分布', () => {
    render(<StageActivityRunCard run={run} />);
    expect(screen.getByText('课前调查：复习偏好')).toBeTruthy();
    expect(screen.getByText('课堂活动进行中')).toBeTruthy();
    // 3 人参与 / 应到 10（阶段 2 起文案统一为「人参与」）
    expect(screen.getByText('人参与 / 应到 10')).toBeTruthy();
    expect(screen.getByText('看视频')).toBeTruthy();
    expect(screen.getByText('67% (2)')).toBeTruthy();
    expect(screen.getByText('33% (1)')).toBeTruthy();
  });

  it('文本题只展示作答份数，不展示任何原文', () => {
    render(<StageActivityRunCard run={run} />);
    expect(screen.getByText('份')).toBeTruthy();
    // 阶段 2 起由通用块渲染：文本题只出一张计数卡，原文（含"给老师的建议"的内容）不上屏
    expect(screen.getByText('给老师的建议')).toBeTruthy();
    expect(screen.queryByText('看视频')).toBeTruthy();
    expect(document.body.textContent).not.toContain('刷题的技巧');
  });

  it('结束后展示「已结束」标记', () => {
    render(<StageActivityRunCard run={{ ...run, expired: true, active: false }} />);
    expect(screen.getByText('课堂活动 · 已结束')).toBeTruthy();
  });
});
