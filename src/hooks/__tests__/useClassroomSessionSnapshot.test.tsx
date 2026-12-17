import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

const socketState = vi.hoisted(() => ({
  listeners: [] as Array<(socket: any) => void>,
}));

vi.mock('../../services/socket-service', () => ({
  onSocketInstance: (listener: (socket: any) => void) => {
    socketState.listeners.push(listener);
    return () => {
      socketState.listeners = socketState.listeners.filter((item) => item !== listener);
    };
  },
}));

import { useClassroomSessionSnapshot, CLASSROOM_SNAPSHOT_FALLBACK_MS } from '../useClassroomSessionSnapshot';

function createSocket() {
  const handlers = new Map<string, Set<(payload?: any) => void>>();
  return {
    connected: true,
    handlers,
    on: vi.fn((event: string, handler: (payload?: any) => void) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler);
    }),
    off: vi.fn((event: string, handler: (payload?: any) => void) => {
      handlers.get(event)?.delete(handler);
    }),
    emit: vi.fn(),
    emitEvent(event: string, payload?: any) {
      handlers.get(event)?.forEach((handler) => handler(payload));
    },
    listenerCount(event: string) {
      return handlers.get(event)?.size || 0;
    },
  };
}

function stubFetch(overrides?: { sessionStatus?: number; stageStatus?: number }) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/classroom/sessions/')) {
      const status = overrides?.sessionStatus ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => ({
          hasActiveSession: true,
          stage: 'IN_CLASS_TEACHING',
          session: { current_segment_id: 'seg-2' },
          activePoll: { id: 'poll-1' },
          activeBuzzer: null,
          activeActivityRun: { runId: 'run-1' },
        }),
      };
    }
    if (url.includes('/api/classroom/stage/')) {
      const status = overrides?.stageStatus ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => ({ attendance: { online: 7 }, pacing: { TOO_FAST: 1, SLOW: 2, CONFUSED: 3, CLEAR: 4 } }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('useClassroomSessionSnapshot（P3-2）', () => {
  beforeEach(() => {
    socketState.listeners = [];
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('首次拉取快照，并在事件到达时立即回拉（120ms 合并）', async () => {
    const fetchMock = stubFetch();
    const socket = createSocket();
    const { result } = renderHook(() => useClassroomSessionSnapshot('les-1'));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => socketState.listeners.forEach((listener) => listener(socket)));

    expect(result.current.stage).toBe('IN_CLASS_TEACHING');
    expect(result.current.session?.current_segment_id).toBe('seg-2');
    expect(result.current.activePoll?.id).toBe('poll-1');
    expect(result.current.activeActivityRun?.runId).toBe('run-1');
    expect(result.current.onlineCount).toBe(7);
    expect(result.current.pacing.CLEAR).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 同一批事件合并为一次刷新
    act(() => {
      socket.emitEvent('classroom:stage_changed', { lessonId: 'les-1' });
      socket.emitEvent('classroom:activity_run_updated', { lessonId: 'les-1' });
      socket.emitEvent('classroom:quick_poll_started', { lessonId: 'les-1' });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // 其他课节的事件不触发本课节刷新
    act(() => socket.emitEvent('classroom:stage_changed', { lessonId: 'les-other' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // 15 秒兜底
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLASSROOM_SNAPSHOT_FALLBACK_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('重连与页面恢复可见时立即刷新', async () => {
    const fetchMock = stubFetch();
    const socket = createSocket();
    renderHook(() => useClassroomSessionSnapshot('les-1'));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => socketState.listeners.forEach((listener) => listener(socket)));
    expect(socketState.listeners).toHaveLength(1);
    expect(socket.listenerCount('classroom:stage_changed')).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      socket.emitEvent('connect');
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    visibility.mockRestore();
  });

  it('卸载时清理 socket 订阅、兜底定时器与可见性监听', async () => {
    const fetchMock = stubFetch();
    const socket = createSocket();
    const { unmount } = renderHook(() => useClassroomSessionSnapshot('les-1'));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => socketState.listeners.forEach((listener) => listener(socket)));
    expect(socket.listenerCount('classroom:stage_changed')).toBe(1);

    unmount();
    expect(socket.listenerCount('classroom:stage_changed')).toBe(0);
    expect(socket.listenerCount('connect')).toBe(0);
    expect(socketState.listeners).toHaveLength(0);

    const callsAfterUnmount = fetchMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLASSROOM_SNAPSHOT_FALLBACK_MS * 2);
    });
    expect(fetchMock.mock.calls.length).toBe(callsAfterUnmount);
  });

  it('401/403/404 终止轮询并保留终端错误', async () => {
    const fetchMock = stubFetch({ sessionStatus: 403 });
    const { result } = renderHook(() => useClassroomSessionSnapshot('les-1'));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.terminalError?.status).toBe(403);
    expect(result.current.health).toBe('error');
    const calls = fetchMock.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CLASSROOM_SNAPSHOT_FALLBACK_MS * 2);
    });
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});
