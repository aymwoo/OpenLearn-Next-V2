import { describe, it, expect, vi } from 'vitest';
import { completeExitTicketAndUnlock } from '../ClassroomOverlays';

describe('IL0ZVP：通票完成后解锁并回看板', () => {
  const makeDeps = (overrides: Record<string, unknown> = {}) => ({
    onUnlocked: vi.fn(),
    onError: vi.fn(),
    lang: 'zh' as const,
    fetchImpl: vi.fn(),
    ...overrides,
  });

  it('服务端确认后才切换视图，并请求本课节的学生自解锁端点', async () => {
    const deps = makeDeps({
      fetchImpl: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, unlocked: true }),
      }),
    });

    await completeExitTicketAndUnlock('les-1', deps);

    expect(deps.fetchImpl).toHaveBeenCalledWith(
      '/api/classroom/sessions/les-1/exit-ticket/complete',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(deps.onUnlocked).toHaveBeenCalledTimes(1);
    expect(deps.onError).not.toHaveBeenCalled();
  });

  it('未解锁成功时给出明确错误反馈，且不切换视图', async () => {
    const deps = makeDeps({
      fetchImpl: vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({ error: '尚未提交本课结课通票，不能解锁' }),
      }),
    });

    await completeExitTicketAndUnlock('les-1', deps);

    expect(deps.onUnlocked).not.toHaveBeenCalled();
    expect(deps.onError).toHaveBeenCalledWith(
      '结课通票完成失败',
      expect.stringContaining('尚未提交本课结课通票'),
      'error',
    );
  });

  it('没有课节时直接给出警告，不发请求也不切换视图', async () => {
    const deps = makeDeps();
    await completeExitTicketAndUnlock(null, deps);
    expect(deps.fetchImpl).not.toHaveBeenCalled();
    expect(deps.onUnlocked).not.toHaveBeenCalled();
    expect(deps.onError).toHaveBeenCalledWith('无法完成结课通票', expect.any(String), 'warning');
  });
});
