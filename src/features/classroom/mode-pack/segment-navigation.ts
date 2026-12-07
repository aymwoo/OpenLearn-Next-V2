/** 教学环节序列导航：统一边界语义，供宿主推进与工作区 UI 共用。 */
export interface SegmentNavigationItem {
  id: string;
}

/**
 * 基于当前环节 id 在序列中按 delta 求目标下标。
 * 当前环节不在序列中或目标越界时返回 -1（不绕回、不产生非法 id）。
 */
export function resolveSegmentStepIndex(
  segments: readonly SegmentNavigationItem[],
  activeSegmentId: string | null | undefined,
  delta: number,
): number {
  const currentIndex = segments.findIndex((segment) => segment.id === activeSegmentId);
  if (currentIndex < 0 || delta === 0) return -1;
  const targetIndex = currentIndex + delta;
  return targetIndex >= 0 && targetIndex < segments.length ? targetIndex : -1;
}
