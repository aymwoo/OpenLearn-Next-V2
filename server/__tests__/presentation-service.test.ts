import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  PRESENTATION_DISCONNECT_GRACE_MS,
  PresentationService,
  toPresentationPayload,
} from '../services/presentation-service.js';
import { lessonPresenters } from '../shared-state.js';

describe('PresentationService · 学生演示租约', () => {
  let service: PresentationService;

  const start = (overrides: Record<string, unknown> = {}) =>
    service.start({
      lessonId: 'L1',
      classId: 'c1',
      studentId: 's1',
      studentName: '张三',
      socketId: 'sock-1',
      startedBy: 'teacher-1',
      ...overrides,
    });

  beforeEach(() => {
    lessonPresenters.clear();
    service = new PresentationService();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    lessonPresenters.clear();
  });

  it('创建租约，并拒绝同一课节的第二名演示者', () => {
    const first = start();
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.state.studentId).toBe('s1');
    expect(service.isPresenter('L1', 's1')).toBe(true);

    const second = start({ studentId: 's2', studentName: '李四', socketId: 'sock-2' });
    expect(second).toMatchObject({ ok: false, code: 'PRESENTATION_ACTIVE' });
    expect(service.get('L1')?.studentId).toBe('s1');
  });

  it('同一学生重复指定是幂等的，并刷新 owner socket', () => {
    start();
    const again = start({ socketId: 'sock-1b' });
    expect(again.ok).toBe(true);
    expect(service.get('L1')?.socketId).toBe('sock-1b');
  });

  it('拒绝第二名演示者时不会取消现有租约的断线宽限', () => {
    start();
    const expired: string[] = [];
    service.handleDisconnect('sock-1', (state) => expired.push(state.studentId));

    expect(start({ studentId: 's2', studentName: '李四', socketId: 'sock-2' })).toMatchObject({
      ok: false,
      code: 'PRESENTATION_ACTIVE',
    });

    // 现有租约仍按原宽限回收，不会因为一次被拒的指定而永久占位。
    vi.advanceTimersByTime(PRESENTATION_DISCONNECT_GRACE_MS);
    expect(service.get('L1')).toBeUndefined();
    expect(expired).toEqual(['s1']);
  });

  it('参数缺失时拒绝', () => {
    expect(start({ lessonId: '' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(start({ studentId: '' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });

  it('状态上报做白名单与范围裁剪', () => {
    start();
    service.updateState('L1', { tab: 'whiteboard', page: 3, segmentId: 'seg-1' });
    expect(service.get('L1')).toMatchObject({ tab: 'whiteboard', page: 3, segmentId: 'seg-1' });

    service.updateState('L1', { tab: 'not-a-tab' as never, page: -1 });
    expect(service.get('L1')).toMatchObject({ tab: 'whiteboard', page: 3 });
  });

  it('断线宽限内可重绑，超时则结束并回调', () => {
    start();
    const expired: string[] = [];
    // owner 在线时，另一标签页不能抢
    expect(service.bindSocket('L1', 's1', 'sock-2')).toBe(false);

    service.handleDisconnect('sock-1', (state) => expired.push(state.studentId));
    expect(service.get('L1')?.expiresAt).toBeTypeOf('number');

    // 宽限期内允许接管
    expect(service.bindSocket('L1', 's1', 'sock-2')).toBe(true);
    expect(service.get('L1')?.socketId).toBe('sock-2');
    expect(expired).toEqual([]);
    vi.advanceTimersByTime(PRESENTATION_DISCONNECT_GRACE_MS);
    expect(service.get('L1')?.studentId).toBe('s1');

    // 再次断开且不重连 → 超时结束
    service.handleDisconnect('sock-2', (state) => expired.push(state.studentId));
    vi.advanceTimersByTime(PRESENTATION_DISCONNECT_GRACE_MS);
    expect(service.get('L1')).toBeUndefined();
    expect(expired).toEqual(['s1']);
  });

  it('按学生结束租约', () => {
    start();
    expect(service.stopByStudent('s1', 'lesson-ended')?.lessonId).toBe('L1');
    expect(service.get('L1')).toBeUndefined();
    expect(service.stopByStudent('s1', 'lesson-ended')).toBeNull();
  });

  it('租约被外部清理后残留的宽限定时器不会吞掉新租约的断线回收', () => {
    start();
    service.handleDisconnect('sock-1', () => {});

    // 模拟 `clearLessonRuntimeState`：共享 Map 被清空，但 service 内的定时器仍在。
    lessonPresenters.delete('L1');

    // 新学生开始演示：旧的宽限定时器必须被取消。
    const next = start({ studentId: 's2', studentName: '李四', socketId: 'sock-2' });
    expect(next.ok).toBe(true);
    vi.advanceTimersByTime(PRESENTATION_DISCONNECT_GRACE_MS);
    expect(service.get('L1')?.studentId).toBe('s2');

    // 新租约的断线必须重新进入宽限并按时回收。
    const expired: string[] = [];
    service.handleDisconnect('sock-2', (state) => expired.push(state.studentId));
    expect(service.get('L1')?.expiresAt).toBeTypeOf('number');
    vi.advanceTimersByTime(PRESENTATION_DISCONNECT_GRACE_MS);
    expect(service.get('L1')).toBeUndefined();
    expect(expired).toEqual(['s2']);
  });

  it('生成给客户端的载荷：active 带演示者与状态，inactive 带结束原因', () => {
    const started = start();
    if (!started.ok) return;
    expect(toPresentationPayload(started.state, true)).toMatchObject({
      lessonId: 'L1',
      active: true,
      presenter: { studentId: 's1', studentName: '张三' },
    });
    expect(toPresentationPayload(started.state, false, 'teacher-stopped')).toEqual({
      lessonId: 'L1',
      classId: 'c1',
      active: false,
      reason: 'teacher-stopped',
    });
  });
});
