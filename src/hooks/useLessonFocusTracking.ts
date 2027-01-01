/**
 * 学生端课堂专注度采集（Issue IL7FHS）。
 *
 * ## 采集边界
 *
 * 只在「学生本人停留在某节课的课堂视图，且该课节处于授课中」时采集：
 *  - `activeRole === 'student'`：教师端与展示窗永不采集；
 *  - `studentViewStatus === 'lesson'`：在学习面板 / 作业工作区不采集；
 *  - 服务端 `focus-tracking` 返回 `enabled`：课前准备、结课通票、简报阶段不采集。
 *
 * 第 3 条是**服务端判定**而不是客户端猜测 —— 客户端只是先问再采，即便判断被绕过，
 * 服务端仍会在写入前用 `classroom_sessions.stage = IN_CLASS_TEACHING` 拒收。
 *
 * ## 为什么客户端也要去重
 *
 * 切标签页时 `blur` 与 `visibilitychange(hidden)` 会几乎同时触发，服务端已有 1.5s
 * 合并窗口，但客户端再挡一层可以省掉一半无用请求（尤其是大班课堂同时切屏）。
 */
import { useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { appStore } from '../store/appStore';
import {
  fetchFocusTracking,
  reportFocusEvent,
  type ClassroomFocusEventType,
  type ClassroomFocusTrackingState,
} from '../services/classroom-focus';

/** 客户端侧同一次离开的去重窗口（服务端另有 1.5s 合并窗口）。 */
const CLIENT_DEDUPE_MS = 1200;

const PRIVACY_NOTICE_KEY_PREFIX = 'openlearn:focus-notice:';

/** 只声明用到的两个方法：避免为了 `on/off` 把整个 socket.io-client 类型引进来。 */
interface FocusTrackingSocket {
  on?: (event: string, handler: (payload?: { lessonId?: string }) => void) => void;
  off?: (event: string, handler: (payload?: { lessonId?: string }) => void) => void;
}

export interface UseLessonFocusTrackingOptions {
  /** `useClassroomSocket` 暴露的 socketRef（用于跟随 stage 变化重算开关）。 */
  socketRef: MutableRefObject<FocusTrackingSocket | null>;
  activeRole: 'teacher' | 'student';
  activeStudentId: string | null;
  selectedLesson: string | null;
  studentViewStatus: 'dashboard' | 'lesson' | 'assignment';
  lang: 'zh' | 'en';
  addToast: (title: string, message: string, type: 'info' | 'success' | 'warning' | 'error') => void;
}

export function useLessonFocusTracking(options: UseLessonFocusTrackingOptions): void {
  const { socketRef, activeRole, activeStudentId, selectedLesson, studentViewStatus, lang, addToast } = options;

  const active = activeRole === 'student' && studentViewStatus === 'lesson' && !!selectedLesson && !!activeStudentId;

  const [tracking, setTracking] = useState<ClassroomFocusTrackingState | null>(null);
  const enabled = active && tracking?.enabled === true && tracking.lessonId === selectedLesson;

  // 监听器只在开关变化时重挂，文案/提示函数走 ref，避免因 addToast 身份变化反复重挂。
  const langRef = useRef(lang);
  const addToastRef = useRef(addToast);
  useEffect(() => {
    langRef.current = lang;
  }, [lang]);
  useEffect(() => {
    addToastRef.current = addToast;
  }, [addToast]);

  // 1) 先问再采：进入课节 / 阶段变化时重新确认采集开关。
  useEffect(() => {
    if (!active || !selectedLesson) {
      setTracking(null);
      return;
    }
    let cancelled = false;
    const check = () => {
      void fetchFocusTracking(selectedLesson).then((res) => {
        if (cancelled) return;
        setTracking(res.ok ? res.data : null);
      });
    };
    check();

    const socket = socketRef.current;
    const onStageChanged = (data?: { lessonId?: string }) => {
      if (!data?.lessonId || data.lessonId === selectedLesson) check();
    };
    socket?.on?.('classroom:stage_changed', onStageChanged);
    return () => {
      cancelled = true;
      socket?.off?.('classroom:stage_changed', onStageChanged);
    };
  }, [active, selectedLesson, socketRef]);

  // 2) 隐私告知：每生每课只提示一次（localStorage 只为抑制重复提示，不含任何事件数据）。
  useEffect(() => {
    if (!enabled || !selectedLesson || !activeStudentId || !tracking) return;
    const key = `${PRIVACY_NOTICE_KEY_PREFIX}${activeStudentId}:${selectedLesson}`;
    // 无痕模式 / 禁用存储时读取失败，按「未提示过」处理：隐私告知宁可多提示一次。
    const alreadyNotified = (() => {
      try {
        const stored = localStorage.getItem(key) === '1';
        if (!stored) localStorage.setItem(key, '1');
        return stored;
      } catch {
        return false;
      }
    })();
    if (alreadyNotified) return;
    const zh = langRef.current === 'zh';
    addToastRef.current(
      zh ? '本节课会记录离开窗口的时间' : 'Window focus is recorded this lesson',
      tracking.privacyNotice[zh ? 'zh' : 'en'],
      'info',
    );
  }, [enabled, selectedLesson, activeStudentId, tracking]);

  // 3) 采集：仅在开关打开期间挂监听，卸载/关课立即摘除。
  useEffect(() => {
    if (!enabled || !selectedLesson || !activeStudentId) return;

    let lastLeftAt = 0;
    /** 已上报离开、尚未上报返回：只有在这个状态下才发送 return，避免无意义请求。 */
    let pending = false;

    const sendLeft = (type: ClassroomFocusEventType) => {
      const now = Date.now();
      if (now - lastLeftAt < CLIENT_DEDUPE_MS) return;
      lastLeftAt = now;
      pending = true;
      const studentName = appStore.getState().students.find((s) => s.id === activeStudentId)?.name ?? null;
      void reportFocusEvent(selectedLesson, type, {
        occurredAt: now,
        studentName,
        // 关闭标签页时普通 fetch 会被中断，pagehide 必须走 keepalive。
        keepalive: type === 'pagehide',
      });
    };

    const sendReturn = () => {
      if (!pending) return;
      pending = false;
      void reportFocusEvent(selectedLesson, 'return', { occurredAt: Date.now() });
    };

    const onBlur = () => {
      // 切标签页时 blur 与 visibilitychange 都会来；隐藏态统一交给 visibilitychange 判定，
      // blur 只处理「窗口失焦但页面仍可见」（如点了另一个应用窗口）。
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      sendLeft('blur');
    };
    const onFocus = () => sendReturn();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') sendLeft('visibilitychange');
      else sendReturn();
    };
    const onPageHide = () => sendLeft('pagehide');

    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [enabled, selectedLesson, activeStudentId]);
}
