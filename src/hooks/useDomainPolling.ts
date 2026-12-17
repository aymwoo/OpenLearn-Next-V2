import { useEffect, useRef } from 'react';
import type { SessionType } from '../types/app';

/**
 * P3-5：把原来的 2 秒全量轮询按领域拆成三条独立轮询。
 *
 * 旧实现（`useAppPolling`）在同一个 2 秒 tick 里串行拉课程、名册、管理域、
 * 白板等所有数据，课堂页因此每分钟固定产生数百次请求。拆开后：
 *
 * - 课节域（lessons / commands / schedules / elements）保持低频兜底；
 * - 名册域（classes / students / labs / vfs）独立节奏；
 * - 管理域（events / approvals / processes）只在非课堂页启用。
 *
 * 现有的 `useAppPolling` 仍作为兼容组合导出，旧测试与旧调用点无需改动。
 */

export type PollingDomain = 'lesson' | 'roster' | 'admin';

interface BasePollingOptions {
  session: SessionType | null;
  enabled?: boolean;
  intervalMs?: number;
}

export interface LessonPollingOptions extends BasePollingOptions {
  activeStudentId: string | null;
  selectedLesson: string | null;
  selectedAssignment: any | null;
  fetchLessons: () => Promise<void>;
  fetchPlugins: () => Promise<void>;
  fetchRegisteredCommands: () => Promise<void>;
  fetchTodaySchedules: () => Promise<void>;
  fetchElements: (lessonId: string) => Promise<void>;
}

export interface RosterPollingOptions extends BasePollingOptions {
  currentVfsParent: string | null;
  expandedClassId: string | null;
  fetchClasses: () => Promise<void>;
  fetchStudents: () => Promise<void>;
  fetchLabs: () => Promise<void>;
  fetchVfs: (parent: string | null) => Promise<void>;
  fetchClassStudents: (classId: string) => Promise<void>;
}

export interface AdminPollingOptions extends BasePollingOptions {
  showProcessLogs: string | null;
  fetchEvents: () => Promise<void>;
  fetchApprovals: () => Promise<void>;
  fetchProcesses: () => Promise<void>;
  fetchProcessLogs: (id: string) => Promise<void>;
}

/** 单条领域轮询的公共循环：首次立即执行，之后按间隔串行执行（上一轮未结束不叠加）。 */
function usePollingLoop(active: boolean, enabled: boolean, intervalMs: number, run: () => Promise<void>): void {
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (!active || !enabled) return;

    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await runRef.current();
      } finally {
        inFlight = false;
      }
    };

    void tick();
    const id = setInterval(() => void tick(), intervalMs);
    return () => clearInterval(id);
  }, [active, enabled, intervalMs]);
}

export function useLessonPolling(options: LessonPollingOptions): void {
  const {
    session,
    enabled = true,
    intervalMs = 2000,
    activeStudentId,
    selectedLesson,
    selectedAssignment,
    fetchLessons,
    fetchPlugins,
    fetchRegisteredCommands,
    fetchTodaySchedules,
    fetchElements,
  } = options;

  const stateRef = useRef({ activeStudentId, selectedLesson, selectedAssignment });
  stateRef.current = { activeStudentId, selectedLesson, selectedAssignment };

  const hasSession = Boolean(session);
  // 插件清单只在挂载时拉一次（旧行为：2 秒 tick 不重复拉）
  useEffect(() => {
    if (!hasSession || !enabled) return;
    void fetchPlugins();
  }, [hasSession, enabled, fetchPlugins]);

  usePollingLoop(hasSession, enabled, intervalMs, async () => {
    await Promise.all([fetchLessons(), fetchRegisteredCommands(), fetchTodaySchedules().catch(() => {})]);

    const { selectedLesson: lesson, selectedAssignment: assignment, activeStudentId: studentId } = stateRef.current;
    // 与旧实现一致：作业激活时只拉作业房间，否则拉课节房间。
    if (assignment) {
      await fetchElements(`assignment-${assignment.id}-student-${studentId || assignment.student_id}`);
    } else if (lesson) {
      await fetchElements(lesson);
    }
  });
}

export function useRosterPolling(options: RosterPollingOptions): void {
  const {
    session,
    enabled = true,
    intervalMs = 2000,
    currentVfsParent,
    expandedClassId,
    fetchClasses,
    fetchStudents,
    fetchLabs,
    fetchVfs,
    fetchClassStudents,
  } = options;

  const stateRef = useRef({ currentVfsParent, expandedClassId });
  stateRef.current = { currentVfsParent, expandedClassId };

  const isTeacher = session?.role === 'teacher';
  usePollingLoop(isTeacher, enabled, intervalMs, async () => {
    await Promise.all([fetchClasses(), fetchStudents(), fetchLabs(), fetchVfs(stateRef.current.currentVfsParent)]);
    if (stateRef.current.expandedClassId) {
      await fetchClassStudents(stateRef.current.expandedClassId);
    }
  });
}

export function useAdminPolling(options: AdminPollingOptions): void {
  const {
    session,
    enabled = true,
    intervalMs = 2000,
    showProcessLogs,
    fetchEvents,
    fetchApprovals,
    fetchProcesses,
    fetchProcessLogs,
  } = options;

  const showProcessLogsRef = useRef(showProcessLogs);
  showProcessLogsRef.current = showProcessLogs;

  const isAdmin =
    session?.role === 'teacher' &&
    (session?.subRole === 'administrator' || session?.username === 'admin' || session?.userId === 'usr_admin');

  usePollingLoop(isAdmin, enabled, intervalMs, async () => {
    await Promise.all([fetchEvents(), fetchApprovals(), fetchProcesses()]);
    if (showProcessLogsRef.current) {
      await fetchProcessLogs(showProcessLogsRef.current);
    }
  });
}

/** 课堂页的领域节奏（P3-5）：管理域停拉，其余域降频。 */
export const CLASSROOM_PAGE_INTERVALS = {
  lesson: 5000,
  roster: 10000,
} as const;
