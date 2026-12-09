import { useCallback, useEffect, useRef, useState } from 'react';
import { contentEqual } from '../../utils/contentEqual';
import { frontendEventBus } from '../../services/event-bus.js';

export interface SegmentGateProgressView {
  current: number;
  target: number;
  unit?: string;
}

export interface SegmentGateView {
  type: string;
  allowed: boolean;
  reason?: string;
  progress?: SegmentGateProgressView;
}

export interface SegmentAccessState {
  status: 'idle' | 'loading' | 'open' | 'locked';
  allowed: boolean;
  reason?: string;
  progress?: SegmentGateProgressView;
  gates: SegmentGateView[];
  visibleSegmentId: string | null;
  segmentId: string | null;
  /** 服务端判定应跟随全班当前环节：把本地指针对齐到 visibleSegmentId 即可，不是门禁拒绝。 */
  followedClassSegment: boolean;
  /** 全班当前学案活动指针（IL153V）：学生进课 / 刷新 / 迟到进入时据此恢复活动标签页。 */
  activeActivityId: string | null;
}

const IDLE: SegmentAccessState = {
  status: 'idle',
  allowed: true,
  gates: [],
  visibleSegmentId: null,
  segmentId: null,
  followedClassSegment: false,
  activeActivityId: null,
};

function lockedFallback(segmentId: string | null, reason: string): SegmentAccessState {
  return {
    status: 'locked',
    allowed: false,
    reason,
    gates: [],
    visibleSegmentId: null,
    segmentId,
    followedClassSegment: false,
    activeActivityId: null,
  };
}

/**
 * 向服务端核对「当前学生能否看到这个环节」。
 * 未达标、网络失败、无法识别的响应都保持锁定。锁定期间每 5 秒再问一次。
 */
export function useSegmentAccess(lessonId: string | null, targetSegmentId: string | null): SegmentAccessState {
  const [state, setState] = useState<SegmentAccessState>(IDLE);
  // Issue IL1BFS：门禁广播 / 5s 重试 / 提交后回刷可能在同一时刻叠加。
  // 并发请求既浪费课堂带宽，又会让先发后到的响应用旧判定覆盖新判定。
  const inflightKeyRef = useRef<string | null>(null);
  const pendingKeyRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);

  const apply = useCallback((next: SegmentAccessState) => {
    // 判定结果没变化就保留原对象，避免整页（含学案 iframe）跟着重渲染。
    setState((prev) => (contentEqual(prev, next) ? prev : next));
  }, []);

  const refresh = useCallback(async () => {
    if (!lessonId || !targetSegmentId) {
      apply(IDLE);
      return;
    }
    const key = `${lessonId}::${targetSegmentId}`;
    if (inflightKeyRef.current === key) {
      pendingKeyRef.current = key;
      return;
    }
    inflightKeyRef.current = key;
    const seq = ++requestSeqRef.current;
    setState((prev) =>
      prev.segmentId === targetSegmentId && (prev.status === 'open' || prev.status === 'locked')
        ? prev
        : { ...prev, status: 'loading', segmentId: targetSegmentId },
    );
    try {
      const res = await fetch(`/api/lessons/${encodeURIComponent(lessonId)}/segment-access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ targetSegmentId }),
      });
      const body = await res.json().catch(() => null);
      if (seq !== requestSeqRef.current) return;
      if (typeof body?.allowed === 'boolean') {
        const gates = Array.isArray(body.gates) ? (body.gates as SegmentGateView[]) : [];
        apply({
          status: body.allowed ? 'open' : 'locked',
          allowed: body.allowed,
          reason: typeof body.reason === 'string' ? body.reason : undefined,
          progress: body.progress,
          gates,
          visibleSegmentId:
            typeof body.visibleSegmentId === 'string' ? body.visibleSegmentId : body.allowed ? targetSegmentId : null,
          segmentId: targetSegmentId,
          followedClassSegment: body.followedClassSegment === true,
          activeActivityId: typeof body.activeActivityId === 'string' ? body.activeActivityId : null,
        });
        return;
      }
      apply(
        lockedFallback(
          targetSegmentId,
          res.ok ? '进入条件返回了无法识别的结果' : `进入条件暂时无法核对（HTTP ${res.status}）`,
        ),
      );
    } catch {
      if (seq === requestSeqRef.current) apply(lockedFallback(targetSegmentId, '进入条件服务不可达，已暂时锁定'));
    } finally {
      if (inflightKeyRef.current === key) inflightKeyRef.current = null;
      if (pendingKeyRef.current === key) {
        pendingKeyRef.current = null;
        void refresh();
      }
    }
  }, [lessonId, targetSegmentId, apply]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onRefresh = () => {
      void refresh();
    };
    window.addEventListener('openlearn:segment-gate-changed', onRefresh);
    const unsubQuiz = frontendEventBus.subscribe('QuizSubmitted', onRefresh);
    const unsubAssignment = frontendEventBus.subscribe('assignment.submitted', onRefresh);
    return () => {
      window.removeEventListener('openlearn:segment-gate-changed', onRefresh);
      unsubQuiz();
      unsubAssignment();
    };
  }, [refresh]);

  useEffect(() => {
    if (state.status !== 'locked' || !lessonId || !targetSegmentId) return;
    const timer = window.setInterval(() => {
      void refresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [state.status, lessonId, targetSegmentId, refresh]);

  return state;
}
