import { useCallback, useRef } from 'react';

/**
 * 课节白板的写回调（新增 / 更新 / 删除）。
 *
 * 教师授课视图与「学生演示」复用同一套 HTTP 写逻辑与失败提示：
 * 演示期间学生临时获得本课节的写权限，服务端负责租约校验；
 * 前端只关心请求本身，避免两份实现漂移。
 */

export type WhiteboardWriteToast = (
  title: string,
  message: string,
  type?: 'info' | 'success' | 'warning' | 'error',
) => void;

export interface UseLessonWhiteboardWritesOptions {
  lessonId: string | null;
  fetchElements: (lessonId: string) => void;
  addToast?: WhiteboardWriteToast;
  lang?: 'zh' | 'en';
}

export function useLessonWhiteboardWrites({
  lessonId,
  fetchElements,
  addToast,
  lang = 'zh',
}: UseLessonWhiteboardWritesOptions) {
  const lastFailureAtRef = useRef(0);

  const notifyFailure = useCallback(
    (status: number) => {
      if (!addToast) return;
      const now = Date.now();
      // 同一轮失败只提示一次，避免白板连续保存把 toast 刷屏。
      if (now - lastFailureAtRef.current < 5000) return;
      lastFailureAtRef.current = now;
      const isRateLimited = status === 429;
      addToast(
        lang === 'zh' ? '白板保存失败' : 'Whiteboard save failed',
        lang === 'zh'
          ? isRateLimited
            ? '请求过于频繁，本次改动未保存。请稍后重试（课堂内多台设备共用同一出口 IP 时容易触发）。'
            : `服务端返回 HTTP ${status}，本次改动未保存，请稍后重试。`
          : isRateLimited
            ? 'Too many requests — the change was not saved. Please retry in a moment.'
            : `Server returned HTTP ${status}; the change was not saved.`,
        'warning',
      );
    },
    [addToast, lang],
  );

  const add = useCallback(
    async (type: string, data: unknown, options?: { elementId?: string }) => {
      if (!lessonId) return;
      const res = await fetch(`/api/lessons/${lessonId}/whiteboard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // elementId：调用方自带 id 时原样落库（IKZ57Y）。
        body: JSON.stringify({ type, data, elementId: options?.elementId }),
      });
      if (!res.ok) {
        notifyFailure(res.status);
        return;
      }
      fetchElements(lessonId);
      const payload = await res.json().catch(() => null);
      return payload?.elementId ?? options?.elementId;
    },
    [lessonId, notifyFailure, fetchElements],
  );

  const update = useCallback(
    async (elementId: string, data: unknown) => {
      if (!lessonId) return;
      const res = await fetch(`/api/lessons/${lessonId}/whiteboard/${elementId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data }),
      });
      if (!res.ok) {
        notifyFailure(res.status);
        return;
      }
      fetchElements(lessonId);
    },
    [lessonId, notifyFailure, fetchElements],
  );

  const remove = useCallback(
    async (elementId: string) => {
      if (!lessonId) return;
      const res = await fetch(`/api/lessons/${lessonId}/whiteboard/${elementId}`, { method: 'DELETE' });
      if (!res.ok) {
        notifyFailure(res.status);
        return;
      }
      fetchElements(lessonId);
    },
    [lessonId, notifyFailure, fetchElements],
  );

  return { add, update, remove };
}
