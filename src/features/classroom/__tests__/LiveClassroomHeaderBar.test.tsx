import React, { useRef } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LiveClassroomHeaderBar } from '../LiveClassroomHeaderBar';
import type { ClassroomSyncChannel } from '../../../services/classroom-sync-channel';
import type { LockMode } from '../../../types/app';

type Lessons = React.ComponentProps<typeof LiveClassroomHeaderBar>['lessons'];

function Harness({ lessons, lang = 'zh' }: { lessons: Lessons; lang?: string }) {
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
      isClassLocked={false}
      classLockMode={'full' as LockMode}
      handleToggleClassLock={asyncNoop}
      lockingClass={false}
      setIsDiagnosticCenterOpen={noop}
      setIsMasteryPredictionOpen={noop}
      setCollabInitialGalleryMode={noop}
      setIsGroupCollabOpen={noop}
      setIsShowcaseDiffOpen={noop}
      setIsPeerReviewShowcaseOpen={noop}
      setIsParentNotificationOpen={noop}
      setIsMacroRunnerOpen={noop}
      setIsHardwareSettingsOpen={noop}
      syncChannelRef={syncChannelRef}
      onlineStudentIds={[]}
      liveClassAcknowledgedMap={new Map()}
      onTimeRemainingChange={noop}
    />
  );
}

describe('LiveClassroomHeaderBar 授课课节下拉', () => {
  it('每一项都显示课程名与课程类型', () => {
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
});
