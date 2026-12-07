import { describe, it, expect, beforeEach } from 'vitest';
import { presentationStore } from '../presentationStore';

describe('presentationStore · 学生演示状态', () => {
  beforeEach(() => presentationStore.getState().reset());

  it('收到 active 广播后识别演示者并缓存 Tab / 页码', () => {
    presentationStore.getState().setFromEvent({
      lessonId: 'L1',
      active: true,
      presenter: { studentId: 's1', studentName: '张三' },
      tab: 'whiteboard',
      page: 2,
    });

    const state = presentationStore.getState();
    expect(state.active).toBe(true);
    expect(state.presenter).toEqual({ studentId: 's1', studentName: '张三' });
    expect(state.tab).toBe('whiteboard');
    expect(state.page).toBe(2);
    expect(state.isPresenter('s1')).toBe(true);
    expect(state.isPresenter('s2')).toBe(false);
  });

  it('收到 inactive 广播时清空演示者状态并保留结束原因', () => {
    presentationStore.getState().setFromEvent({
      lessonId: 'L1',
      active: true,
      presenter: { studentId: 's1', studentName: '张三' },
      page: 3,
    });
    presentationStore.getState().setFromEvent({ lessonId: 'L1', active: false, reason: 'teacher-stopped' });

    const state = presentationStore.getState();
    expect(state.active).toBe(false);
    expect(state.presenter).toBeNull();
    expect(state.page).toBeNull();
    expect(state.reason).toBe('teacher-stopped');
  });

  it('setPage / setTab 只在演示期间生效', () => {
    presentationStore.getState().setPage(5);
    presentationStore.getState().setTab('courseware');
    expect(presentationStore.getState().page).toBeNull();

    presentationStore.getState().setFromEvent({
      lessonId: 'L1',
      active: true,
      presenter: { studentId: 's1', studentName: '张三' },
    });
    presentationStore.getState().setPage(5);
    presentationStore.getState().setTab('courseware');
    expect(presentationStore.getState().page).toBe(5);
    expect(presentationStore.getState().tab).toBe('courseware');
  });

  it('忽略缺少 lessonId 的异常载荷', () => {
    presentationStore.getState().setFromEvent({ active: true } as never);
    expect(presentationStore.getState().active).toBe(false);
  });
});
