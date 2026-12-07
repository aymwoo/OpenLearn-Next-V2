import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

/**
 * 课堂「学案活动指针」（Issue IL153V）。
 *
 * 与 `presentationStore` 同一定位：服务端会话是唯一真值，本 store 只缓存
 * `settings_json.viewState.activeActivityId` 的本地镜像，供教师工作区、学生学案视图
 * 与迟到/重连恢复读取。
 *
 * 为什么单独一个 store 而不塞进 AppDataContext：活动指针是**课节级教学光标**，
 * 写入方是「教师操作 + 服务端广播」，读取方只有学案工作区与学案视图；
 * 沿 `activeSegmentId` 那样逐层透传会横跨 6 个组件，而它并不参与其它课堂逻辑。
 */
export interface ClassroomActivityCursorState {
  /** 游标所属课节；切课后旧值立即失效，避免把上一节课的活动带进新课堂。 */
  lessonId: string | null;
  activeActivityId: string | null;
  /** 写入指针；`lessonId` 为空时清空。 */
  setCursor: (lessonId: string | null | undefined, activityId: string | null | undefined) => void;
  reset: () => void;
}

export const classroomActivityCursorStore = createStore<ClassroomActivityCursorState>((set) => ({
  lessonId: null,
  activeActivityId: null,

  setCursor: (lessonId, activityId) =>
    set({
      lessonId: lessonId ? String(lessonId) : null,
      activeActivityId: lessonId && activityId ? String(activityId) : null,
    }),

  reset: () => set({ lessonId: null, activeActivityId: null }),
}));

/** 非 React 环境（socket 回调 / effect）读取：课节不匹配一律视为「未指认」。 */
export function readActivityCursor(lessonId: string | null | undefined): string | null {
  if (!lessonId) return null;
  const state = classroomActivityCursorStore.getState();
  return state.lessonId === lessonId ? state.activeActivityId : null;
}

/** 组件订阅：课节不匹配时返回 null，切课当帧即失效。 */
export function useActivityCursor(lessonId: string | null | undefined): string | null {
  return useStore(classroomActivityCursorStore, (state) =>
    lessonId && state.lessonId === lessonId ? state.activeActivityId : null,
  );
}
