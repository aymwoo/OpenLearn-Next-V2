/**
 * Issue IL14JX：学案活动按教学环节归类。
 *
 * 归属优先级：
 *   1. 教师显式指派的 `segment_id`（只在环节仍存在时有效）；
 *   2. 未指派 / 指派失效时，按活动 type 推断环节语义（导学 / 研读 / 练习）；
 *   3. 仍无法归类的活动进入「未归属」集合，由调用方兜底展示，绝不丢弃。
 *
 * 规则只对未指派活动生效 —— 存量课节没有 segment_id，也能按既有
 * 「预习 → 研读 → 练习」语义落位，不会全挤进同一个环节。
 */
import { xueanSegmentTypeForActivity } from '../../../packages/core/plugin-host/course-delivery-mode.js';

export type GroupableActivity = {
  id: string;
  segment_id?: string | null;
  type: string;
};

export type GroupableSegment = {
  id: string;
  type?: string | null;
};

export type XueanActivityGroups<T> = {
  bySegmentId: Map<string, T[]>;
  unassigned: T[];
};

/** 内置活动类型 → 学案环节语义。插件类型不参与推断，交给显式指派 / 未归属兜底。 */
const ACTIVITY_SEGMENT_KIND: Record<string, 'preview' | 'study' | 'drill'> = {
  reading: 'preview',
  courseware: 'preview',
  discussion: 'study',
  survey: 'study',
  quiz: 'drill',
  submission: 'drill',
  form: 'drill',
  scratch: 'drill',
};

/** 活动 type → 推断的环节 type；插件类型 / 未知类型返回 null。 */
export function inferSegmentTypeForActivity(type: string): string | null {
  const kind = ACTIVITY_SEGMENT_KIND[type];
  return kind ? xueanSegmentTypeForActivity(kind) : null;
}

function segmentMatchesType(segment: GroupableSegment, target: string): boolean {
  const actual = typeof segment.type === 'string' ? segment.type.trim() : '';
  if (actual === target) return true;
  // `xuean` 与 `xuean:study` 是同一研读语义的两种写法。
  return target === 'xuean' && actual === 'xuean:study';
}

/**
 * 把课时级活动列表按环节分组。
 *
 * 一个活动只会落进一个环节：显式指派优先，其次按 type 找第一个匹配的环节，
 * 再退到通用 `xuean` 环节；都没有则进 unassigned。这样切换/广播环节时
 * 大纲内容会随环节变化，且不会出现同一活动在多个环节重复。
 */
export function groupXueanActivities<T extends GroupableActivity>(
  activities: readonly T[],
  segments: readonly GroupableSegment[],
): XueanActivityGroups<T> {
  const bySegmentId = new Map<string, T[]>(segments.map((segment) => [segment.id, []] as [string, T[]]));
  const unassigned: T[] = [];

  for (const activity of activities) {
    const explicitId = typeof activity.segment_id === 'string' ? activity.segment_id.trim() : '';
    if (explicitId && bySegmentId.has(explicitId)) {
      bySegmentId.get(explicitId)!.push(activity);
      continue;
    }

    const inferredType = inferSegmentTypeForActivity(activity.type);
    let target: GroupableSegment | undefined;
    if (inferredType) {
      target = segments.find((segment) => segmentMatchesType(segment, inferredType));
      // 只有通用 `xuean` 环节时，所有已知学案活动都归到它，避免存量课节空白。
      if (!target) target = segments.find((segment) => segmentMatchesType(segment, 'xuean'));
    }
    if (target) bySegmentId.get(target.id)!.push(activity);
    else unassigned.push(activity);
  }

  return { bySegmentId, unassigned };
}
