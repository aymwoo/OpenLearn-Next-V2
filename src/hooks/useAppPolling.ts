import { useEffect } from 'react';
import type { SessionType } from '../types/app';
import {
  CLASSROOM_PAGE_INTERVALS,
  useAdminPolling,
  useLessonPolling,
  useRosterPolling,
  type AdminPollingOptions,
  type LessonPollingOptions,
  type RosterPollingOptions,
} from './useDomainPolling';

export interface UseAppPollingOptions {
  session: SessionType | null;
  showProcessLogs: string | null;
  activeStudentId: string | null;
  currentVfsParent: string | null;
  selectedLesson: string | null;
  selectedAssignment: any | null;
  expandedClassId: string | null;
  /**
   * 当前教师端 Tab（P3-5）。传 `live_class` 时停拉管理域、课节/名册域降频；
   * 不传时保持旧的全量 2 秒轮询（兼容既有单测与外部调用）。
   */
  activeTab?: string | null;

  fetchLessons: () => Promise<void>;
  fetchPlugins: () => Promise<void>;
  fetchRegisteredCommands: () => Promise<void>;
  fetchEvents: () => Promise<void>;
  fetchApprovals: () => Promise<void>;
  fetchProcesses: () => Promise<void>;
  fetchClasses: () => Promise<void>;
  fetchTodaySchedules: () => Promise<void>;
  fetchStudents: () => Promise<void>;
  fetchLabs: () => Promise<void>;
  fetchVfs: (parent: string | null) => Promise<void>;
  fetchProcessLogs: (id: string) => Promise<void>;
  fetchClassStudents: (classId: string) => Promise<void>;
  fetchElements: (lessonId: string) => Promise<void>;
}

/**
 * 按领域组合轮询（P3-5）。
 *
 * 拆分后每条域独立计时，互不阻塞；课堂页（`activeTab === 'live_class'`）
 * 不再拉管理域，课节/名册域降到 5s/10s。`activeTab` 缺省时三条域均为
 * 2s，保持与改造前一致，避免影响既有调用与测试。
 */
export function useAppPolling(options: UseAppPollingOptions): void {
  const {
    session,
    showProcessLogs,
    activeStudentId,
    currentVfsParent,
    selectedLesson,
    selectedAssignment,
    expandedClassId,
    activeTab,
    fetchLessons,
    fetchPlugins,
    fetchRegisteredCommands,
    fetchEvents,
    fetchApprovals,
    fetchProcesses,
    fetchClasses,
    fetchTodaySchedules,
    fetchStudents,
    fetchLabs,
    fetchVfs,
    fetchProcessLogs,
    fetchClassStudents,
    fetchElements,
  } = options;

  const isClassroomPage = activeTab === 'live_class';
  const lessonInterval = isClassroomPage ? CLASSROOM_PAGE_INTERVALS.lesson : 2000;
  const rosterInterval = isClassroomPage ? CLASSROOM_PAGE_INTERVALS.roster : 2000;

  useLessonPolling({
    session,
    intervalMs: lessonInterval,
    activeStudentId,
    selectedLesson,
    selectedAssignment,
    fetchLessons,
    fetchPlugins,
    fetchRegisteredCommands,
    fetchTodaySchedules,
    fetchElements,
  });

  useRosterPolling({
    session,
    intervalMs: rosterInterval,
    currentVfsParent,
    expandedClassId,
    fetchClasses,
    fetchStudents,
    fetchLabs,
    fetchVfs,
    fetchClassStudents,
  });

  useAdminPolling({
    session,
    enabled: !isClassroomPage,
    showProcessLogs,
    fetchEvents,
    fetchApprovals,
    fetchProcesses,
    fetchProcessLogs,
  });

  // VFS 目录切换与课节切换是「立即刷新」语义，不等待下一次领域 tick。
  const vfsRole = session?.role;
  useEffect(() => {
    if (vfsRole === 'teacher') {
      fetchVfs(currentVfsParent);
    }
  }, [currentVfsParent, vfsRole, fetchVfs]);

  useEffect(() => {
    if (selectedLesson) {
      fetchElements(selectedLesson);
    }
  }, [selectedLesson, fetchElements]);
}

export type { AdminPollingOptions, LessonPollingOptions, RosterPollingOptions };
