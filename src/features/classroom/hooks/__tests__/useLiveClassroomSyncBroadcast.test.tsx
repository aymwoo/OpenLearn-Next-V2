import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useLiveClassroomSyncBroadcast } from '../useLiveClassroomSyncBroadcast';
import type { TeacherMiddleTab } from '../../map-teacher-middle-tab';

/**
 * Issue IL186Z：锁定专注只能由教师显式开课动作触发。
 *
 * 回归点：以前 useLiveClassroomSyncBroadcast 会根据 isClassLocked 自动
 * broadcastLockClass，导致教师仅在首页选择班级/课程时，残留的 locked_lesson_id
 * 就被广播给学生端，学生被提前锁定。现在锁定/解锁统一由服务端
 * POST /api/classes/:classId/lock_lesson（unlock_lesson）的
 * classroom.lock_changed 事件广播，本 hook 不再自动广播锁定。
 */
const { broadcastLockClassSpy } = vi.hoisted(() => ({
  broadcastLockClassSpy: vi.fn(),
}));

vi.mock('../../../../services/classroom-sync-channel', () => ({
  CLASSROOM_SYNC_CHANNEL_NAME: 'test-classroom-sync',
  ClassroomSyncChannel: class {
    onMessage = vi.fn(() => () => {});
    setLessonContext = vi.fn();
    broadcastChangeLesson = vi.fn();
    broadcastChangeSegment = vi.fn();
    broadcastChangeTab = vi.fn();
    broadcastLockClass = broadcastLockClassSpy;
    broadcastShowcaseDiff = vi.fn();
    destroy = vi.fn();
  },
}));

type Props = Parameters<typeof useLiveClassroomSyncBroadcast>[0];

function makeProps(overrides: Partial<Props> = {}): Props {
  return {
    selectedLesson: 'lesson-1',
    liveClassSelectedClassId: 'class-1',
    activeSegmentId: null,
    middleTab: 'whiteboard' as TeacherMiddleTab,
    liveClassIsActive: false,
    students: [],
    lang: 'zh',
    addToast: vi.fn(),
    setLiveClassAcknowledgedMap: vi.fn(),
    setLiveClassFeed: vi.fn(),
    hasActiveSession: false,
    ...overrides,
  };
}

describe('useLiveClassroomSyncBroadcast 锁定广播（IL186Z）', () => {
  beforeEach(() => {
    broadcastLockClassSpy.mockClear();
  });

  it('教师仅在首页切换班级/课程时不广播锁定', () => {
    let props = makeProps();
    const { rerender, unmount } = renderHook(() => useLiveClassroomSyncBroadcast(props));
    expect(broadcastLockClassSpy).not.toHaveBeenCalled();

    // 切换课程与班级只应同步课程上下文，不应触发锁定广播
    props = makeProps({ selectedLesson: 'lesson-2', liveClassSelectedClassId: 'class-2' });
    rerender();
    expect(broadcastLockClassSpy).not.toHaveBeenCalled();

    unmount();
  });

  it('学生列表残留锁定态且存在进行中会话时也不广播锁定', () => {
    const studentsWithResidualLock = [{ id: 's1', name: '学生', locked_lesson_id: 'lesson-1' }];
    const props = makeProps({ students: studentsWithResidualLock, hasActiveSession: true });
    const { unmount } = renderHook(() => useLiveClassroomSyncBroadcast(props));
    expect(broadcastLockClassSpy).not.toHaveBeenCalled();
    unmount();
  });
});
