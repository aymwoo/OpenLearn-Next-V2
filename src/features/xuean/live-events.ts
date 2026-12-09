/**
 * 学案课堂的实时事件名与房间名（教师端 / 学生端共用）。
 *
 * 与服务端一一对齐：
 * - `server/classroom-events.ts` 定义内核事件类型与发布入口；
 * - `server/event-routing.ts` 的声明式路由表决定下发时的 Socket 事件名与目标房间。
 * 前端只保留这一份字符串，避免同一个事件名在教师端、学生端各写一遍而悄悄漂移。
 */

/** 学生 / 教师上报活动进度后的刷新信号（只投课节教师房间 + 班主任房间）。 */
export const ACTIVITY_PROGRESS_EVENT = 'activity-progress-updated';

/** 教师催办某个学生的活动（只投学生本人房间）。 */
export const ACTIVITY_NUDGED_EVENT = 'activity-nudged';

/**
 * 学案讨论留言新增 / 删除（Issue IL1BEQ）。
 *
 * 载荷只带 `lessonId / activityId / discussionId / change` 等定位字段，
 * 正文一律由客户端回拉，所以学生端也收不到额外内容。
 */
export const LESSON_DISCUSSION_EVENT = 'lesson-discussion-changed';

/** 与服务端 `presence.lessonStaffRoom` 同口径的房间名（学生永不加入）。 */
export const lessonStaffRoomName = (lessonId: string): string => `lesson-staff-${lessonId}`;
