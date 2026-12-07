import { describe, expect, it } from 'vitest';
import { resolveSegmentStepIndex } from '../segment-navigation';

const segments = [{ id: 'seg-a' }, { id: 'seg-b' }, { id: 'seg-c' }];

describe('resolveSegmentStepIndex', () => {
  it('按 delta 求相邻环节下标', () => {
    expect(resolveSegmentStepIndex(segments, 'seg-b', -1)).toBe(0);
    expect(resolveSegmentStepIndex(segments, 'seg-b', 1)).toBe(2);
  });

  it('首尾越界返回 -1，不绕回', () => {
    expect(resolveSegmentStepIndex(segments, 'seg-a', -1)).toBe(-1);
    expect(resolveSegmentStepIndex(segments, 'seg-c', 1)).toBe(-1);
  });

  it('当前环节不在序列中、无当前环节或 delta 为 0 时返回 -1', () => {
    expect(resolveSegmentStepIndex(segments, 'missing', 1)).toBe(-1);
    expect(resolveSegmentStepIndex(segments, null, -1)).toBe(-1);
    expect(resolveSegmentStepIndex(segments, 'seg-b', 0)).toBe(-1);
  });

  it('空序列安全返回 -1', () => {
    expect(resolveSegmentStepIndex([], 'seg-a', 1)).toBe(-1);
  });
});
