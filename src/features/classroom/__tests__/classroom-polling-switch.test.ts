import { describe, it, expect } from 'vitest';
import { isLegacyClassroomPollingEnabled } from '../ClassroomInteractiveCockpit';

describe('课堂轮询回退开关（P3-3）', () => {
  it('只有 classroomPolling=legacy 时启用旧轮询', () => {
    expect(isLegacyClassroomPollingEnabled('?classroomPolling=legacy')).toBe(true);
    expect(isLegacyClassroomPollingEnabled('?foo=1&classroomPolling=legacy')).toBe(true);
    expect(isLegacyClassroomPollingEnabled('?classroomPolling=event')).toBe(false);
    expect(isLegacyClassroomPollingEnabled('')).toBe(false);
  });
});
