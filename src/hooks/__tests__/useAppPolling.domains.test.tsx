import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAppPolling, type UseAppPollingOptions } from '../useAppPolling';
import type { SessionType } from '../../types/app';

function createOptions(session: SessionType, activeTab?: string): UseAppPollingOptions {
  return {
    session,
    activeTab,
    showProcessLogs: null,
    activeStudentId: null,
    currentVfsParent: null,
    selectedLesson: null,
    selectedAssignment: null,
    expandedClassId: null,
    fetchLessons: vi.fn().mockResolvedValue(undefined),
    fetchPlugins: vi.fn().mockResolvedValue(undefined),
    fetchRegisteredCommands: vi.fn().mockResolvedValue(undefined),
    fetchEvents: vi.fn().mockResolvedValue(undefined),
    fetchApprovals: vi.fn().mockResolvedValue(undefined),
    fetchProcesses: vi.fn().mockResolvedValue(undefined),
    fetchClasses: vi.fn().mockResolvedValue(undefined),
    fetchTodaySchedules: vi.fn().mockResolvedValue(undefined),
    fetchStudents: vi.fn().mockResolvedValue(undefined),
    fetchLabs: vi.fn().mockResolvedValue(undefined),
    fetchVfs: vi.fn().mockResolvedValue(undefined),
    fetchProcessLogs: vi.fn().mockResolvedValue(undefined),
    fetchClassStudents: vi.fn().mockResolvedValue(undefined),
    fetchElements: vi.fn().mockResolvedValue(undefined),
  };
}

const adminSession: SessionType = {
  role: 'teacher',
  subRole: 'administrator',
  userId: 'usr_admin',
  username: 'admin',
  name: 'Admin',
};

describe('useAppPolling 分域轮询（P3-5）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('课堂页停拉管理域，课节 5s、名册 10s', async () => {
    const options = createOptions(adminSession, 'live_class');
    renderHook(() => useAppPolling(options));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(options.fetchLessons).toHaveBeenCalledTimes(1);
    expect(options.fetchClasses).toHaveBeenCalledTimes(1);
    expect(options.fetchEvents).not.toHaveBeenCalled();
    expect(options.fetchApprovals).not.toHaveBeenCalled();
    expect(options.fetchProcesses).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(options.fetchLessons).toHaveBeenCalledTimes(2);
    expect(options.fetchClasses).toHaveBeenCalledTimes(1);
    expect(options.fetchEvents).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(options.fetchLessons).toHaveBeenCalledTimes(3);
    expect(options.fetchClasses).toHaveBeenCalledTimes(2);
    expect(options.fetchEvents).not.toHaveBeenCalled();
  });

  it('非课堂页保持管理域 2s 轮询', async () => {
    const options = createOptions(adminSession, 'dashboard');
    renderHook(() => useAppPolling(options));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(options.fetchEvents).toHaveBeenCalledTimes(2);
    expect(options.fetchApprovals).toHaveBeenCalledTimes(2);
    expect(options.fetchProcesses).toHaveBeenCalledTimes(2);
    expect(options.fetchLessons).toHaveBeenCalledTimes(2);
  });
});
