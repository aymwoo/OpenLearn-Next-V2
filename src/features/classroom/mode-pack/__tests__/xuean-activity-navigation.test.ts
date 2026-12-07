import { describe, expect, it } from 'vitest';
import {
  groupActivitiesBySegment,
  isXueanActivityPublished,
  resolveActivityStepIndex,
  xueanActivityTypeLabel,
  type XueanActivityLike,
} from '../xuean-activity-navigation';

const NOW = 1_700_000_000_000;

const activity = (overrides: Partial<XueanActivityLike> = {}): XueanActivityLike => ({
  id: 'act-1',
  title: '活动',
  type: 'reading',
  visible: 1,
  release_at: null,
  ...overrides,
});

describe('isXueanActivityPublished', () => {
  it('visible=0 / false 一律未发布', () => {
    expect(isXueanActivityPublished(activity({ visible: 0 }), NOW)).toBe(false);
    expect(isXueanActivityPublished(activity({ visible: false }), NOW)).toBe(false);
  });

  it('release_at 为空或已到时间才发布', () => {
    expect(isXueanActivityPublished(activity({ release_at: null }), NOW)).toBe(true);
    expect(isXueanActivityPublished(activity({ release_at: NOW - 1 }), NOW)).toBe(true);
    expect(isXueanActivityPublished(activity({ release_at: NOW + 1 }), NOW)).toBe(false);
  });

  it('缺省 visible 视为已发布（与活动表默认值一致）', () => {
    expect(isXueanActivityPublished(activity({ visible: undefined }), NOW)).toBe(true);
  });
});

describe('resolveActivityStepIndex', () => {
  const activities = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('已有指针时前后移动一格', () => {
    expect(resolveActivityStepIndex(activities, 'b', -1)).toBe(0);
    expect(resolveActivityStepIndex(activities, 'b', 1)).toBe(2);
  });

  it('边界返回 -1，不绕回', () => {
    expect(resolveActivityStepIndex(activities, 'a', -1)).toBe(-1);
    expect(resolveActivityStepIndex(activities, 'c', 1)).toBe(-1);
  });

  it('还没有指针时「下一个」落在第一个活动，「上一个」不猜', () => {
    expect(resolveActivityStepIndex(activities, null, 1)).toBe(0);
    expect(resolveActivityStepIndex(activities, undefined, 1)).toBe(0);
    expect(resolveActivityStepIndex(activities, null, -1)).toBe(-1);
  });

  it('指针不在序列中（未发布/已删除）按「还没有指针」处理；空序列与 delta=0 不产生目标', () => {
    expect(resolveActivityStepIndex(activities, 'missing', 1)).toBe(0);
    expect(resolveActivityStepIndex(activities, 'missing', -1)).toBe(-1);
    expect(resolveActivityStepIndex([], 'a', 1)).toBe(-1);
    expect(resolveActivityStepIndex(activities, 'b', 0)).toBe(-1);
  });
});

describe('groupActivitiesBySegment', () => {
  const segments = [
    { id: 'seg-read', title: '预习', type: 'xuean:preview' },
    { id: 'seg-submit', title: '研读', type: 'xuean' },
    { id: 'seg-quiz', title: '练习', type: 'xuean:drill' },
  ];

  it('按活动类型归到承载它的环节', () => {
    const groups = groupActivitiesBySegment(segments, [
      activity({ id: 'r1', type: 'reading' }),
      activity({ id: 'q1', type: 'quiz' }),
      activity({ id: 'q2', type: 'quiz' }),
      activity({ id: 's1', type: 'submission' }),
    ]);
    expect(groups.map((g) => [g.segment?.id, g.title, g.activities.map((a) => a.id)])).toEqual([
      ['seg-read', '预习', ['r1']],
      ['seg-quiz', '练习', ['q1', 'q2']],
      ['seg-submit', '研读', ['s1']],
    ]);
  });

  it('时间轴没有对应环节时退回类型标签，而不是丢弃活动', () => {
    const groups = groupActivitiesBySegment([], [activity({ id: 'd1', type: 'discussion' })]);
    expect(groups).toHaveLength(1);
    expect(groups[0].segment).toBeNull();
    expect(groups[0].title).toBe(xueanActivityTypeLabel('discussion'));
    expect(groups[0].activities.map((a) => a.id)).toEqual(['d1']);
  });

  it('同类型的多个环节只在第一个上成组（活动表没有 segment_id）', () => {
    const duplicated = [
      { id: 'seg-a', title: '练习一', type: 'xuean:drill' },
      { id: 'seg-b', title: '练习二', type: 'xuean:drill' },
    ];
    const groups = groupActivitiesBySegment(duplicated, [
      activity({ id: 'q1', type: 'quiz' }),
      activity({ id: 'q2', type: 'quiz' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].segment?.id).toBe('seg-a');
    expect(groups[0].activities).toHaveLength(2);
  });
});
