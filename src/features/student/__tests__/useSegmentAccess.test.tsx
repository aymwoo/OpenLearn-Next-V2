// @vitest-environment jsdom
/**
 * Issue IL1BFS：学生端门禁判定在「广播 + 5s 重试 + 提交回刷」叠加时会并发请求，
 * 先发后到的响应还会覆盖新判定；同时每次响应都换一个新对象，把整页（含学案 iframe）
 * 一起重渲染，观感就是持续闪动。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useSegmentAccess } from '../useSegmentAccess';

const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body }) as unknown as Response;

const allowedBody = { allowed: true, gates: [], visibleSegmentId: 'seg-2' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useSegmentAccess — 并发合并与内容去重（IL1BFS）', () => {
  it('同一判定的并发刷新合并为一次请求，结束后补一次尾随刷新', async () => {
    let resolveFirst: (value: Response) => void = () => {};
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementation(async () => jsonResponse(allowedBody));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useSegmentAccess('lesson-1', 'seg-2'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    act(() => {
      window.dispatchEvent(new CustomEvent('openlearn:segment-gate-changed'));
      window.dispatchEvent(new CustomEvent('openlearn:segment-gate-changed'));
      window.dispatchEvent(new CustomEvent('openlearn:segment-gate-changed'));
    });
    // 请求在飞时，后续三次广播不各自发请求，只记一次尾随刷新。
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst(jsonResponse(allowedBody));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(result.current.status).toBe('open');
    expect(result.current.visibleSegmentId).toBe('seg-2');
  });

  it('判定结果没有变化时保留同一状态引用，避免下游整页重渲染', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(allowedBody));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useSegmentAccess('lesson-1', 'seg-2'));
    await waitFor(() => expect(result.current.status).toBe('open'));
    const previous = result.current;

    act(() => {
      window.dispatchEvent(new CustomEvent('openlearn:segment-gate-changed'));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    expect(result.current).toBe(previous);
  });
});
