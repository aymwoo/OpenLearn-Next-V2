import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ClassroomBriefingView } from '../ClassroomBriefingView';
import type { StudentType } from '../../../types/app';

afterEach(cleanup);

describe('ClassroomBriefingView: 课后学情复盘与分层派发集成', () => {
  const mockStudents: StudentType[] = [
    {
      id: 'st-001',
      name: '赵同学',
      student_number: '202601',
      email: 'zhao@example.com',
      created_at: Date.now(),
    },
    {
      id: 'st-002',
      name: '钱同学',
      student_number: '202602',
      email: 'qian@example.com',
      created_at: Date.now(),
    },
  ];

  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, assignmentId: `ast-${url.length}-${Date.now()}` }),
        });
      }
      if (url.includes('panoramic-report')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            session: { durationMin: 45 },
            metrics: {
              quizAccuracy: 88,
              pollVotesTotal: 25,
              exitTicketsAvgRating: 4.8,
              topPuzzledConcept: '动能定理临界条件',
            },
            students: [
              {
                studentId: 'st-001',
                studentName: '赵同学',
                studentNumber: '202601',
                attendance: true,
                quizScore: 92,
                accuracy: 0.92,
                pollsAnswered: 5,
                exitRating: 5,
              },
              {
                studentId: 'st-002',
                studentName: '钱同学',
                studentNumber: '202602',
                attendance: true,
                quizScore: 68,
                accuracy: 0.68,
                pollsAnswered: 1,
                exitRating: 2,
                puzzledConcept: '临界受力分解',
              },
            ],
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({
          pacing: { CLEAR: 20, CONFUSED: 4, TOO_FAST: 1 },
        }),
      });
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('渲染 AI 教学副驾反思与差异化任务分流中枢', async () => {
    const addToast = vi.fn();
    render(
      <ClassroomBriefingView
        selectedLesson="les-test"
        lessonTitle="高中物理动能定理"
        selectedClassId="cls-1"
        className="高一(2)班"
        students={mockStudents}
        lang="zh"
        onReturnToTeaching={vi.fn()}
        onReturnToPreClass={vi.fn()}
        addToast={addToast}
      />,
    );

    // 验证 AI 教学副驾反思建议
    await waitFor(() => {
      expect(screen.getByText(/AI 教学副驾反思建议 \(Teaching Co-Pilot\)/i)).toBeTruthy();
    });

    // 验证差异化任务分流中枢已渲染
    expect(screen.getByText('差异化课后巩固派发中枢 (Differentiated Follow-up Hub)')).toBeTruthy();

    // 验证梯队自动归入
    expect(screen.getByText(/A 梯队 · 通关拔高型/)).toBeTruthy();
    expect(screen.getByText(/C 梯队 · 支架补强型/)).toBeTruthy();

    // 验证表格内有个人报告操作列
    expect(screen.getAllByText('个人报告').length).toBeGreaterThan(0);

    // 点击某位学生的“查看”个人报告
    const viewButtons = screen.getAllByRole('button', { name: /查看/i });
    fireEvent.click(viewButtons[0]);

    // 弹窗唤出并显示报告与勋章
    await waitFor(() => {
      expect(screen.getByText(/课堂全景表现个人报告与家校同步成长单/)).toBeTruthy();
      expect(screen.getByText(/家校互联·家长端同步文案/)).toBeTruthy();
    });
  });

  // IL0ZWT：生产调用点必须真的写入作业，不能靠注入 mock 回调掩盖断点。
  it('一键派发按梯队真实落库并接通学生通知通道', async () => {
    const addToast = vi.fn();
    const onBroadcastNotice = vi.fn().mockResolvedValue({ ok: true, deliveredTo: 2 });

    render(
      <ClassroomBriefingView
        selectedLesson="les-test"
        lessonTitle="高中物理动能定理"
        selectedClassId="cls-1"
        className="高一(2)班"
        students={mockStudents}
        lang="zh"
        onReturnToTeaching={vi.fn()}
        onReturnToPreClass={vi.fn()}
        addToast={addToast}
        onBroadcastNotice={onBroadcastNotice}
      />,
    );

    // 等真实学情数据到位：分数胶囊出现，说明梯队已从占位花名册换成 A / C 分流
    await waitFor(() => expect(screen.getByText('(92分)')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /一键派发至全班/i }));

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(
        expect.stringContaining('差异化课后任务已成功派发'),
        expect.any(String),
        'success',
      );
    });

    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => url === '/api/learning-surface-assignments' && init?.method === 'POST',
    );
    expect(postCalls).toHaveLength(2); // B 梯队无人，不应产生空作业
    const bodies = postCalls.map(([, init]) => JSON.parse((init as RequestInit).body as string));
    for (const body of bodies) {
      expect(body).toMatchObject({
        kind: 'traditional',
        classId: 'cls-1',
        lessonId: 'les-test',
        status: 'published',
      });
    }
    const titles = bodies.map((body) => body.title).join('|');
    expect(titles).toContain('【拔高拓展包】');
    expect(titles).toContain('【认知支架包】');
    expect(titles).not.toContain('【稳健巩固包】');
    const payload = JSON.stringify(bodies);
    expect(payload).toContain('赵同学');
    expect(payload).toContain('钱同学');

    expect(onBroadcastNotice).toHaveBeenCalledTimes(1);
    const notice = String(onBroadcastNotice.mock.calls[0][0]);
    expect(notice).toContain('赵同学');
    expect(notice).toContain('【拔高拓展包】');
  });

  it('派发写入失败时教师端报失败而不是假成功', async () => {
    const original = fetchMock.getMockImplementation() as (url: string, init?: RequestInit) => unknown;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: '写入失败' }) });
      }
      return original(url, init);
    });
    const addToast = vi.fn();
    const onBroadcastNotice = vi.fn();

    render(
      <ClassroomBriefingView
        selectedLesson="les-test"
        lessonTitle="高中物理动能定理"
        selectedClassId="cls-1"
        className="高一(2)班"
        students={mockStudents}
        lang="zh"
        onReturnToTeaching={vi.fn()}
        onReturnToPreClass={vi.fn()}
        addToast={addToast}
        onBroadcastNotice={onBroadcastNotice}
      />,
    );

    await waitFor(() => expect(screen.getByText('(92分)')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /一键派发至全班/i }));

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('差异化课后任务派发失败', expect.stringContaining('写入失败'), 'error');
    });
    expect(addToast).not.toHaveBeenCalledWith(expect.stringContaining('已成功派发'), expect.any(String), 'success');
    expect(onBroadcastNotice).not.toHaveBeenCalled();
    expect(screen.queryByText('已全员派发到位')).toBeNull();
  });
});
