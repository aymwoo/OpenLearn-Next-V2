import React, { useRef } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveClassroomHeaderBar } from '../LiveClassroomHeaderBar';
import type { ClassroomSyncChannel } from '../../../services/classroom-sync-channel';
import type { LockMode } from '../../../types/app';
import { resetClassroomToolbarVisibility, setClassroomToolbarPreset } from '../classroomToolbarVisibility';

type Lessons = React.ComponentProps<typeof LiveClassroomHeaderBar>['lessons'];

function Harness({
  lessons,
  lang = 'zh',
  presentation,
}: {
  lessons: Lessons;
  lang?: string;
  presentation?: { active?: boolean; onOpen?: () => void; onStop?: () => void };
}) {
  const userReturnedToPortalRef = useRef(false);
  const enteredClassroomRef = useRef(false);
  const syncChannelRef = useRef<ClassroomSyncChannel | null>(null);
  const noop = vi.fn();
  const asyncNoop = vi.fn(async () => {});

  return (
    <LiveClassroomHeaderBar
      lang={lang}
      liveClassIsActive
      classes={[]}
      liveClassSelectedClassId={null}
      userReturnedToPortalRef={userReturnedToPortalRef}
      enteredClassroomRef={enteredClassroomRef}
      setEntryDecisionReady={noop}
      setShowEntryPortal={noop}
      setShowSessionManager={noop}
      pendingLessonId={null}
      setPendingLessonId={noop}
      lessons={lessons}
      selectedLesson={null}
      setIsSwitchLessonConfirmOpen={noop}
      handleEditLesson={noop}
      handleOpenStudentWindow={noop}
      isStudentWindowOpen={false}
      isPresentationActive={presentation?.active}
      presenterName={presentation?.active ? '张三' : null}
      onOpenPresentation={presentation?.onOpen}
      onStopPresentation={presentation?.onStop}
      isClassLocked={false}
      classLockMode={'full' as LockMode}
      handleToggleClassLock={asyncNoop}
      lockingClass={false}
      syncChannelRef={syncChannelRef}
      onlineStudentIds={[]}
      liveClassAcknowledgedMap={new Map()}
      onTimeRemainingChange={noop}
      onOpenQuickPoll={noop}
      onOpenRollCall={noop}
    />
  );
}

afterEach(() => {
  cleanup();
  resetClassroomToolbarVisibility();
});

describe('LiveClassroomHeaderBar 授课课节下拉', () => {
  it('每一项都显示课程名与课程类型', () => {
    // 课节切换属于「标准及以上」档的常驻入口；极简档下它收进「更多」。
    setClassroomToolbarPreset('standard');
    render(
      <Harness
        lessons={[
          { id: 'l1', title: '板书画课', delivery_mode: 'whiteboard' },
          { id: 'l2', title: '导学课', delivery_mode: 'xuean' },
        ]}
      />,
    );

    const select = screen.getByLabelText('选择授课课程') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      '-- 选择授课课节 --',
      '板书画课（白板）',
      '导学课（学案）',
    ]);
  });

  it('极简档把课节切换收进「更多」，不再占用首屏', () => {
    setClassroomToolbarPreset('minimal');
    render(<Harness lessons={[{ id: 'l1', title: '板书画课', delivery_mode: 'whiteboard' }]} />);

    expect(screen.queryByLabelText('选择授课课程')).toBeNull();
    expect(screen.getByTestId('teacher-header-more')).toBeTruthy();
  });
});

describe('LiveClassroomHeaderBar 学生演示', () => {
  it('未演示时提供指定入口，演示中显示演示者与停止按钮', () => {
    setClassroomToolbarPreset('standard');
    const onOpen = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(<Harness lessons={[]} presentation={{ onOpen, onStop }} />);

    screen.getByLabelText('指定学生演示').click();
    expect(onOpen).toHaveBeenCalledTimes(1);

    rerender(<Harness lessons={[]} presentation={{ active: true, onOpen, onStop }} />);
    expect(screen.getByText(/张三/)).toBeTruthy();
    screen.getByText('停止').click();
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('极简档隐藏演示启动入口，但演示进行中仍必须能停止（安全入口不受档位影响）', () => {
    setClassroomToolbarPreset('minimal');
    const onOpen = vi.fn();
    const onStop = vi.fn();
    render(<Harness lessons={[]} presentation={{ onOpen, onStop }} />);

    expect(screen.queryByLabelText('指定学生演示')).toBeNull();

    render(<Harness lessons={[]} presentation={{ active: true, onOpen, onStop }} />);
    screen.getByText('停止').click();
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});
