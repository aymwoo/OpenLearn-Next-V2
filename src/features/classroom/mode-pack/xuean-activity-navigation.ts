/**
 * 学案活动级导航的共用口径（Issue IL153V）。
 *
 * 活动指针（`activeActivityId`）是课节级教学光标，与环节指针分开：一个环节可能承载
 * 多个同类型活动，点「下一活动」必须能停在同一个环节里的第 2、3 个活动上。
 *
 * 这里只放纯函数：发布判定、步进下标、按环节归类。教师工作区与总览弹层共用同一套，
 * 避免出现「工作区能跳、总览不能跳」这类两套规则。
 */
import { xueanActivityTypeOfSegment } from '../../../../packages/core/plugin-host/course-delivery-mode';

/** 活动摘要：服务端 `lesson_activities` 行按需裁剪后的形状。 */
export interface XueanActivityLike {
  id: string;
  title?: string | null;
  type?: string | null;
  order_index?: number | null;
  /** 显式归属的环节（IL14JX）：跳转时优先于按 type 推断（IL15Q3）。 */
  segment_id?: string | null;
  visible?: number | boolean | null;
  release_at?: number | null;
}

export interface XueanActivitySegmentLike {
  id: string;
  title?: string | null;
  type?: string | null;
}

export interface XueanActivityGroup<T extends XueanActivityLike> {
  /** 承载该组活动的学案环节；时间轴里没有对应环节时为 null。 */
  segment: XueanActivitySegmentLike | null;
  /** 组标题：优先用环节名，没有环节时退回活动类型名。 */
  title: string;
  activities: T[];
}

/** 活动类型短标签：仅用于没有对应环节时的归类标题与总览徽标。 */
export const XUEAN_ACTIVITY_TYPE_LABELS: Record<string, string> = {
  reading: '阅读',
  submission: '作品提交',
  quiz: '测验',
  survey: '调查',
  discussion: '讨论',
  courseware: '课件',
  scratch: '编程',
  form: '填表',
  other: '其他',
};

export function xueanActivityTypeLabel(type: string | null | undefined): string {
  if (!type) return XUEAN_ACTIVITY_TYPE_LABELS.other;
  return XUEAN_ACTIVITY_TYPE_LABELS[type] ?? type;
}

/**
 * 学生是否已能看到该活动。
 *
 * 与 `GET /api/lessons/:lessonId/xuean` 的过滤同口径（visible=1 且 release_at 已到）。
 * 教师端总览据此把未发布的活动渲染成禁用项，而不是把它们从序列里悄悄拿掉。
 */
export function isXueanActivityPublished(activity: XueanActivityLike, now = Date.now()): boolean {
  const visible = typeof activity.visible === 'boolean' ? activity.visible : Number(activity.visible ?? 1) === 1;
  if (!visible) return false;
  const releaseAt = activity.release_at;
  if (releaseAt == null) return true;
  return Number(releaseAt) <= now;
}

/**
 * 在序列里按 delta 求目标下标。
 *
 * - 还没有指针时（刚进课堂）「下一个」落到第一个活动，「上一个」不猜，返回 -1；
 * - 指针不在序列中（例如指向未发布 / 已删除的活动）按「还没有指针」处理：
 *   「下一个」落到第一个可跳转的活动，不把老师卡在一个点不到的位置；
 * - 越界一律返回 -1：不绕回，也不猜一个不存在的活动。
 */
export function resolveActivityStepIndex(
  activities: readonly { id: string }[],
  activeActivityId: string | null | undefined,
  delta: number,
): number {
  if (delta === 0 || activities.length === 0) return -1;
  const currentIndex = activities.findIndex((activity) => activity.id === activeActivityId);
  if (currentIndex < 0) return delta > 0 ? 0 : -1;
  const targetIndex = currentIndex + delta;
  return targetIndex >= 0 && targetIndex < activities.length ? targetIndex : -1;
}

/**
 * 按「承载它的环节」归类（IL14JX 同一口径：活动类型 → 环节类型）。
 *
 * 时间轴上同类型的多个环节只在第一个上成组：活动表本身没有 segment_id，
 * 按环节逐条展开会让同一批活动重复出现多份。
 */
export function groupActivitiesBySegment<T extends XueanActivityLike>(
  segments: readonly XueanActivitySegmentLike[],
  activities: readonly T[],
): XueanActivityGroup<T>[] {
  const groups: XueanActivityGroup<T>[] = [];
  const groupByType = new Map<string, XueanActivityGroup<T>>();

  for (const activity of activities) {
    const type = typeof activity.type === 'string' && activity.type ? activity.type : 'other';
    let group = groupByType.get(type);
    if (!group) {
      const segment = segments.find((item) => xueanActivityTypeOfSegment(item.type) === type) ?? null;
      group = {
        segment,
        title: segment?.title || xueanActivityTypeLabel(type),
        activities: [],
      };
      groupByType.set(type, group);
      groups.push(group);
    }
    group.activities.push(activity);
  }

  return groups;
}
