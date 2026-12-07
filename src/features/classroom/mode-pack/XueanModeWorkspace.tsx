/**
 * 学案 Mode Pack 课中工作区（P2）。
 *
 * 教师端包装 ProgressPanel（进度/批阅）；学生端包装 StudentXueanView。
 * 作答真值仍写 lesson-activities / activity_progress；成功后经 flow.sendMessage
 * 通知 `xuean:task` 通道。成绩面板经 xuean-adapter 投影聚合。
 */
import type { ClassroomActiveSegmentMainSlotProps } from '../../../plugin-host/types';
import { xueanActivityTypeForSegment } from '../../../../packages/core/plugin-host/course-delivery-mode';
import { useActivityCursor } from '../../../store/classroomActivityCursorStore';
import { ProgressPanel } from '../../teacher/xuean/ProgressPanel';
import { StudentXueanView } from '../../student/xuean/StudentXueanView';
import { resolveSegmentStepIndex } from './segment-navigation';
import { XueanActivityNavigation } from './XueanActivityNavigation';

export type XueanModeWorkspaceRole = 'teacher' | 'student';

export function XueanModeWorkspace(props: ClassroomActiveSegmentMainSlotProps & { role?: XueanModeWorkspaceRole }) {
  const { segment, lessonId, classId, flow, role = 'teacher', lang = 'zh' } = props;
  const title = segment.title || segment.id;
  const segmentType = typeof segment.type === 'string' ? segment.type : 'xuean';
  const effectiveLessonId = lessonId || '';
  // 学案环节与活动按类型一一对应（预习 → 阅读、研读 → 作品提交、练习 → 测验）：
  // 课中环节工作区只呈现本环节的活动，不再把整节课的全部环节一并铺开。
  const segmentActivityType = segmentType.startsWith('xuean') ? xueanActivityTypeForSegment(segmentType) : null;
  // 环节导航只读 flow.snapshot，推进动作交回宿主 —— 保证与学生端轮询、计时和广播口径一致。
  const flowSegments = flow.snapshot?.segments ?? [];
  const activeSegmentId = flow.snapshot?.activeSegmentId ?? null;
  const currentIndex = flowSegments.findIndex((item) => item.id === activeSegmentId);
  const canGoPrev = resolveSegmentStepIndex(flowSegments, activeSegmentId, -1) >= 0;
  const canGoNext = resolveSegmentStepIndex(flowSegments, activeSegmentId, 1) >= 0;
  // 活动指针同样取自快照（教师为本地指定值 / 学生为跟随值），不在工作区另建流程引擎。
  const activeActivityId = flow.snapshot?.activeActivityId ?? null;
  // 学生课堂跟随教师活动：store 是实时指针的唯一来源，预览 / 普通学案页没有游标时为空。
  const followedActivityId = useActivityCursor(role === 'student' ? effectiveLessonId : null);

  return (
    <div
      data-testid="mode-xuean-workspace"
      data-role={role}
      data-segment-id={segment.id}
      data-segment-type={segmentType}
      data-lesson-id={effectiveLessonId}
      className="flex h-full min-h-0 w-full flex-col gap-2 overflow-auto"
    >
      {role !== 'student' && (
        <>
          <div className="shrink-0 flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              data-testid="xuean-segment-prev"
              aria-disabled={!canGoPrev}
              onClick={() => {
                if (canGoPrev) flow.stepSegment(-1);
              }}
              className="px-2 py-1 rounded-md border border-theme/50 bg-surface text-xs font-medium text-main hover:bg-surface-secondary aria-disabled:opacity-40 aria-disabled:cursor-not-allowed cursor-pointer"
            >
              {lang === 'zh' ? '‹ 上一环节' : '‹ Previous'}
            </button>
            <span data-testid="xuean-segment-position" className="text-[11px] font-mono text-muted tabular-nums">
              {currentIndex >= 0 ? `${currentIndex + 1} / ${flowSegments.length}` : `— / ${flowSegments.length}`}
            </span>
            <button
              type="button"
              data-testid="xuean-segment-next"
              aria-disabled={!canGoNext}
              onClick={() => {
                if (canGoNext) flow.stepSegment(1);
              }}
              className="px-2 py-1 rounded-md border border-theme/50 bg-surface text-xs font-medium text-main hover:bg-surface-secondary aria-disabled:opacity-40 aria-disabled:cursor-not-allowed cursor-pointer"
            >
              {lang === 'zh' ? '下一环节 ›' : 'Next ›'}
            </button>
          </div>
          <div className="shrink-0 text-xs font-semibold text-muted px-1">
            Mode Pack · 学案工作区
            <span className="ml-2 font-normal">环节：{title}</span>
          </div>
          {effectiveLessonId && (
            <XueanActivityNavigation
              lessonId={effectiveLessonId}
              activeActivityId={activeActivityId}
              segments={flowSegments}
              lang={lang === 'en' ? 'en' : 'zh'}
              onJump={(activity) => {
                flow.setActiveActivity?.(activity);
              }}
            />
          )}
        </>
      )}
      <div className="min-h-0 flex-1">
        {role === 'student' ? (
          effectiveLessonId ? (
            <StudentXueanView
              lessonId={effectiveLessonId}
              lessonTitle={title}
              lang={lang === 'en' ? 'en' : 'zh'}
              // 学生课堂的环节名已由 StudentLessonHeader 单行顶栏承载，卡内不再重复。
              showTitle={false}
              classId={classId ?? null}
              studentId={props.studentId ?? null}
              followedActivityId={followedActivityId}
              onActivityProgressReported={(info) => {
                void flow
                  .sendMessage({
                    channel: 'xuean:task',
                    msgType: 'request',
                    payload: {
                      activityId: info.activityId,
                      status: info.status,
                      segmentId: segment.id,
                      lessonId: effectiveLessonId,
                      classId: classId ?? null,
                    },
                  })
                  .catch(() => {
                    /* 通道通知失败不阻断已写入的进度 */
                  });
              }}
            />
          ) : (
            <p className="text-xs text-muted p-3">缺少课节 id，无法加载学案。</p>
          )
        ) : (
          <ProgressPanel activityType={segmentActivityType} activeActivityId={activeActivityId} />
        )}
      </div>
    </div>
  );
}

export function XueanTeacherModeWorkspace(props: ClassroomActiveSegmentMainSlotProps) {
  return <XueanModeWorkspace {...props} role="teacher" />;
}

export function XueanStudentModeWorkspace(props: ClassroomActiveSegmentMainSlotProps) {
  return <XueanModeWorkspace {...props} role="student" />;
}
