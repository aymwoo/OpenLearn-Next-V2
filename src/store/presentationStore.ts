import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { StudentLessonTab } from '../features/classroom/map-teacher-middle-tab';

/**
 * 学生演示（课堂界面同步）的全局状态。
 *
 * 服务端是唯一真值：本 store 只缓存 `student-presentation-changed` 广播，
 * 供横幅、白板权限、迟到补页等 UI 读取。任何「我是演示者」的判断都必须
 * 以服务端租约广播为准，不能由本地开关决定。
 */
export interface StudentPresentationChangedPayload {
  lessonId: string;
  classId?: string | null;
  active: boolean;
  presenter?: { studentId: string; studentName: string };
  tab?: StudentLessonTab;
  page?: number | null;
  segmentId?: string | null;
  reason?: string;
}

export interface PresentationState {
  lessonId: string | null;
  active: boolean;
  presenter: { studentId: string; studentName: string } | null;
  tab: StudentLessonTab | null;
  page: number | null;
  segmentId: string | null;
  reason: string | null;
  setFromEvent: (payload: StudentPresentationChangedPayload) => void;
  setTab: (tab: StudentLessonTab) => void;
  setPage: (page: number | null) => void;
  isPresenter: (studentId: string | null | undefined) => boolean;
  reset: () => void;
}

const EMPTY_STATE = {
  lessonId: null,
  active: false,
  presenter: null,
  tab: null,
  page: null,
  segmentId: null,
  reason: null,
} as const;

export const presentationStore = createStore<PresentationState>((set, get) => ({
  ...EMPTY_STATE,

  setFromEvent: (payload) =>
    set((state) => {
      if (!payload?.lessonId) return state;
      if (!payload.active) {
        return {
          ...state,
          lessonId: payload.lessonId,
          active: false,
          presenter: null,
          tab: null,
          page: null,
          segmentId: null,
          reason: payload.reason ?? null,
        };
      }
      return {
        ...state,
        lessonId: payload.lessonId,
        active: true,
        presenter: payload.presenter ?? state.presenter,
        tab: payload.tab ?? state.tab,
        page: payload.page !== undefined ? payload.page : state.page,
        segmentId: payload.segmentId !== undefined ? payload.segmentId : state.segmentId,
        reason: null,
      };
    }),

  setTab: (tab) => set((state) => (state.active ? { ...state, tab } : state)),
  setPage: (page) => set((state) => (state.active ? { ...state, page } : state)),

  isPresenter: (studentId) => {
    const state = get();
    return !!(state.active && studentId && state.presenter?.studentId === studentId);
  },

  reset: () => set({ ...EMPTY_STATE }),
}));

export const usePresentationStore = <T>(selector: (state: PresentationState) => T) =>
  useStore(presentationStore, selector);

/** 非 React 环境（socket 回调）读取当前演示状态。 */
export const getPresentationState = () => presentationStore.getState();
