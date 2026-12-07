import { describe, it, expect } from 'vitest';
import { groupXueanActivities, inferSegmentTypeForActivity } from '../xueanActivityGrouping';

describe('学案活动环节归类 (IL14JX)', () => {
  const segments = [
    { id: 'seg-preview', type: 'xuean:preview', title: '预习' },
    { id: 'seg-study', type: 'xuean', title: '研读' },
    { id: 'seg-drill', type: 'xuean:drill', title: '练习' },
  ];

  it('显式 segment_id 优先于 type 规则', () => {
    const result = groupXueanActivities([{ id: 'a1', type: 'quiz', segment_id: 'seg-preview' }], segments);
    expect(result.bySegmentId.get('seg-preview')?.map((a) => a.id)).toEqual(['a1']);
    expect(result.bySegmentId.get('seg-drill')).toEqual([]);
    expect(result.unassigned).toEqual([]);
  });

  it('未指派活动按 type 推断到对应环节', () => {
    const result = groupXueanActivities(
      [
        { id: 'a1', type: 'reading' },
        { id: 'a2', type: 'discussion' },
        { id: 'a3', type: 'quiz' },
        { id: 'a4', type: 'courseware' },
      ],
      segments,
    );
    expect(result.bySegmentId.get('seg-preview')?.map((a) => a.id)).toEqual(['a1', 'a4']);
    expect(result.bySegmentId.get('seg-study')?.map((a) => a.id)).toEqual(['a2']);
    expect(result.bySegmentId.get('seg-drill')?.map((a) => a.id)).toEqual(['a3']);
  });

  it('只有通用 xuean 环节时，已知类型活动都归到它', () => {
    const result = groupXueanActivities(
      [
        { id: 'a1', type: 'reading' },
        { id: 'a2', type: 'quiz' },
      ],
      [{ id: 'seg-only', type: 'xuean' }],
    );
    expect(result.bySegmentId.get('seg-only')?.map((a) => a.id)).toEqual(['a1', 'a2']);
    expect(result.unassigned).toEqual([]);
  });

  it('未知/插件类型进未归属兜底；失效 segment_id 回落 type 规则', () => {
    const result = groupXueanActivities(
      [
        { id: 'a1', type: 'prov_openai:essay' },
        { id: 'a2', type: 'other' },
        { id: 'a3', type: 'reading', segment_id: 'seg-deleted' },
      ],
      segments,
    );
    expect(result.bySegmentId.get('seg-preview')?.map((a) => a.id)).toEqual(['a3']);
    expect(result.unassigned.map((a) => a.id)).toEqual(['a1', 'a2']);
  });

  it('每个活动只落入一个环节，不重复', () => {
    const activities = [
      { id: 'a1', type: 'reading' },
      { id: 'a2', type: 'quiz', segment_id: 'seg-study' },
      { id: 'a3', type: 'survey' },
    ];
    const result = groupXueanActivities(activities, segments);
    const all = [...result.unassigned, ...Array.from(result.bySegmentId.values()).flat()];
    expect(all).toHaveLength(activities.length);
    expect(new Set(all.map((a) => a.id)).size).toBe(activities.length);
  });

  it('inferSegmentTypeForActivity 映射内置类型，插件类型不推断', () => {
    expect(inferSegmentTypeForActivity('reading')).toBe('xuean:preview');
    expect(inferSegmentTypeForActivity('discussion')).toBe('xuean');
    expect(inferSegmentTypeForActivity('quiz')).toBe('xuean:drill');
    expect(inferSegmentTypeForActivity('prov_openai:essay')).toBeNull();
  });
});
