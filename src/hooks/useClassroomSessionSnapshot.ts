import { useCallback, useEffect, useRef, useState } from 'react';
import { onSocketInstance } from '../services/socket-service';
import { isTerminalResourceStatus } from '../utils/polling-guard';

/**
 * 课堂会话快照（P3-2）。
 *
 * 驾驶舱此前的数据来源是 3 秒一次的全量轮询（`ClassroomInteractiveCockpit`）：
 * 每个教师客户端每分钟固定 40 次请求，且事件到达后仍要等下一次 tick 才更新。
 * 本 Hook 把课堂会话的只读快照收敛为「事件驱动 + 15 秒兜底」：
 *
 * - 订阅课堂事件后立即回拉（事件只带定位字段，正文仍由 REST 下发）；
 * - 15 秒兜底轮询覆盖漏事件与时钟类数据；
 * - socket 重连、页面从后台恢复可见时立即刷新，避免长时间陈旧。
 *
 * P3-4 结论：`pacing` 已有 `classroom:pacing_updated` 事件，由驾驶舱直接订阅；
 * `onlineCount` 没有专用事件（只有 `classroom:checkin_submitted` 等间接信号），
 * 因此保留 15 秒兜底，不新增 socket 协议。
 */

/** 触发快照回拉的课堂事件：覆盖阶段、互动运行态与签到。 */
const SNAPSHOT_EVENTS = [
  'classroom:stage_changed',
  'classroom:activity_run_started',
  'classroom:activity_run_updated',
  'classroom:activity_run_finished',
  'classroom:quick_poll_started',
  'classroom:quick_poll_updated',
  'classroom:quick_poll_closed',
  'classroom:buzzer_ready',
  'classroom:buzzer_winner',
  'classroom:buzzer_reset',
  'classroom:checkin_submitted',
] as const;

/** 兜底对账间隔（P3-2 定值；事件缺失时最迟 15 秒收敛）。 */
export const CLASSROOM_SNAPSHOT_FALLBACK_MS = 15_000;

/** 同一批事件在 120ms 内合并成一次回拉，避免密集事件打出一串请求。 */
const EVENT_COALESCE_MS = 120;

export interface ClassroomSessionSnapshot {
  hasActiveSession: boolean;
  stage: string | null;
  session: any | null;
  activePoll: any | null;
  activeBuzzer: any | null;
  activeActivityRun: any | null;
  /** 来自 `stage/data` 的节奏信号；实时更新仍由 `classroom:pacing_updated` 驱动。 */
  pacing: { TOO_FAST: number; SLOW: number; CONFUSED: number; CLEAR: number };
  /** 来自 `stage/data` 的真实在线人数；无数据时为 0。 */
  onlineCount: number;
}

export interface ClassroomSessionSnapshotResult extends ClassroomSessionSnapshot {
  health: 'live' | 'reconnecting' | 'polling' | 'error';
  /** 401/403/404 等不可恢复错误；非空时 Hook 已停止轮询。 */
  terminalError: { status: number; message: string } | null;
  lastSyncedAt: number | null;
  /** 手动触发一次快照刷新。 */
  refresh: () => Promise<void>;
}

const EMPTY_PACING = { TOO_FAST: 0, SLOW: 0, CONFUSED: 0, CLEAR: 0 };

const EMPTY_SNAPSHOT: ClassroomSessionSnapshot = {
  hasActiveSession: false,
  stage: null,
  session: null,
  activePoll: null,
  activeBuzzer: null,
  activeActivityRun: null,
  pacing: EMPTY_PACING,
  onlineCount: 0,
};

function terminalMessage(status: number): string {
  if (status === 401) return '登录状态已失效（401）';
  if (status === 403) return '当前账号无权查看该课堂会话（403）';
  return '课堂会话不存在（404）';
}

export interface UseClassroomSessionSnapshotOptions {
  enabled?: boolean;
  /** 兜底轮询间隔，默认 15 秒。 */
  fallbackMs?: number;
}

export function useClassroomSessionSnapshot(
  lessonId: string | null,
  options: UseClassroomSessionSnapshotOptions = {},
): ClassroomSessionSnapshotResult {
  const { enabled = true, fallbackMs = CLASSROOM_SNAPSHOT_FALLBACK_MS } = options;

  const [snapshot, setSnapshot] = useState<ClassroomSessionSnapshot>(EMPTY_SNAPSHOT);
  const [health, setHealth] = useState<ClassroomSessionSnapshotResult['health']>('polling');
  const [terminalError, setTerminalError] = useState<{ status: number; message: string } | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const terminalRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const snapshotRef = useRef<ClassroomSessionSnapshot>(EMPTY_SNAPSHOT);
  const socketConnectedRef = useRef(false);

  const stopFallback = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // 切换课节：旧的终止态与快照不得带进新课节。
    terminalRef.current = false;
    snapshotRef.current = EMPTY_SNAPSHOT;
    setTerminalError(null);
    setSnapshot(EMPTY_SNAPSHOT);
    setLastSyncedAt(null);
    setHealth('polling');
  }, [lessonId]);

  const refresh = useCallback(async () => {
    if (!lessonId || terminalRef.current) return;
    const seq = ++seqRef.current;
    try {
      const [sessionRes, stageRes] = await Promise.all([
        fetch(`/api/classroom/sessions/${encodeURIComponent(lessonId)}`),
        fetch(`/api/classroom/stage/${encodeURIComponent(lessonId)}/data`),
      ]);

      const terminal = [sessionRes, stageRes].find((res) => isTerminalResourceStatus(res.status));
      if (terminal) {
        terminalRef.current = true;
        stopFallback();
        if (!mountedRef.current || seq !== seqRef.current) return;
        setHealth('error');
        setTerminalError({ status: terminal.status, message: terminalMessage(terminal.status) });
        return;
      }

      if (!sessionRes.ok && !stageRes.ok) {
        throw new Error(`classroom snapshot HTTP ${sessionRes.status}/${stageRes.status}`);
      }

      let next: ClassroomSessionSnapshot | null = null;
      if (sessionRes.ok) {
        const json: any = await sessionRes.json();
        next = {
          hasActiveSession: Boolean(json?.hasActiveSession),
          stage: json?.stage || null,
          session: json?.session || null,
          activePoll: json?.activePoll || null,
          activeBuzzer: json?.activeBuzzer || null,
          activeActivityRun: json?.activeActivityRun || null,
          pacing: snapshotRef.current.pacing,
          onlineCount: snapshotRef.current.onlineCount,
        };
      }

      if (stageRes.ok) {
        const stageJson: any = await stageRes.json();
        const pacing = stageJson?.pacing || EMPTY_PACING;
        if (next) {
          next.onlineCount =
            typeof stageJson?.attendance?.online === 'number' ? stageJson.attendance.online : next.onlineCount;
          next.pacing = pacing;
        } else {
          // 会话接口失败但展台接口成功：只更新在线人数/节奏，保留其余旧值。
          next = {
            ...snapshotRef.current,
            pacing,
            onlineCount:
              typeof stageJson?.attendance?.online === 'number'
                ? stageJson.attendance.online
                : snapshotRef.current.onlineCount,
          };
        }
      }

      if (!mountedRef.current || seq !== seqRef.current || !next) return;
      snapshotRef.current = next;
      setSnapshot(next);
      setLastSyncedAt(Date.now());
      setTerminalError(null);
      setHealth((h) => (h === 'error' ? 'polling' : h === 'reconnecting' && socketConnectedRef.current ? 'live' : h));
    } catch (err) {
      if (!mountedRef.current || terminalRef.current) return;
      setHealth((h) => (h === 'live' ? 'reconnecting' : h));
      console.warn('[ClassroomSessionSnapshot] sync failed:', err);
    }
  }, [lessonId, stopFallback]);

  useEffect(() => {
    if (!enabled || !lessonId) return;
    let active = true;

    void refresh().then(() => {
      if (!active || terminalRef.current) return;
      timerRef.current = setInterval(() => {
        if (terminalRef.current) {
          stopFallback();
          return;
        }
        void refresh();
      }, fallbackMs);
    });

    return () => {
      active = false;
      stopFallback();
    };
  }, [enabled, lessonId, fallbackMs, refresh, stopFallback]);

  // Socket 主导：事件到达立即回拉；重连后也立即刷新。
  useEffect(() => {
    if (!enabled || !lessonId) return;

    let pending: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (pending || terminalRef.current) return;
      pending = setTimeout(() => {
        pending = null;
        if (!terminalRef.current) void refresh();
      }, EVENT_COALESCE_MS);
    };

    let cleanupSocket: (() => void) | null = null;
    const unsubscribe = onSocketInstance((socket) => {
      cleanupSocket?.();

      const handlers = SNAPSHOT_EVENTS.map((event) => {
        const handler = (payload: any) => {
          const payloadLesson = payload?.lessonId;
          if (payloadLesson && payloadLesson !== lessonId) return;
          scheduleRefresh();
        };
        socket.on(event, handler);
        return [event, handler] as const;
      });

      const onConnect = () => {
        if (terminalRef.current) return;
        socketConnectedRef.current = true;
        setHealth('live');
        void refresh();
      };
      const onDisconnect = () => {
        socketConnectedRef.current = false;
        if (!terminalRef.current) setHealth('reconnecting');
      };

      socket.on('connect', onConnect);
      socket.on('disconnect', onDisconnect);
      if (socket.connected) {
        socketConnectedRef.current = true;
        setHealth('live');
      }

      cleanupSocket = () => {
        for (const [event, handler] of handlers) socket.off(event, handler);
        socket.off('connect', onConnect);
        socket.off('disconnect', onDisconnect);
      };
    });

    return () => {
      unsubscribe();
      cleanupSocket?.();
      if (pending) clearTimeout(pending);
    };
  }, [enabled, lessonId, refresh]);

  // 切回前台立即刷新：浏览器节流后台定时器后，避免回来看到陈旧舞台。
  useEffect(() => {
    if (!enabled || !lessonId || typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !terminalRef.current) {
        void refresh();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [enabled, lessonId, refresh]);

  return { ...snapshot, health, terminalError, lastSyncedAt, refresh };
}
