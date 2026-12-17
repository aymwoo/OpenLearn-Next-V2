/**
 * 课堂运行态清理（从 `routes/classroom.ts` 抽出，P1-5）。
 *
 * 会话归档/删除后，若该课节已不存在任何进行中会话，则回收内存态与学生锁定：
 * 结束演示租约（会广播并写审计）、清空四个课节级 Map、解除学生锁定。
 *
 * 由 `server.ts` 作为 `ClassroomRuntimeService.closeSessionRuntime` 注入，
 * 运行时服务本身不直接依赖 `presence.ts` / `shared-state.ts` 的清理实现。
 */
import type Database from 'better-sqlite3';
import { ARCHIVED_REPORT_STAGE } from '../services/classroom-runtime-service.js';
import { clearLessonPresentation } from '../presence.js';
import { clearLessonRuntimeState } from '../shared-state.js';

/**
 * 当课节不再存在任何进行中会话时，清理其内存态与学生锁定状态。
 */
export function cleanupLessonRuntimeIfNoActiveSession(db: Database.Database, lessonId: string): void {
  if (!lessonId) return;

  const activeRemaining = db
    .prepare('SELECT id FROM classroom_sessions WHERE lesson_id = ? AND stage != ? LIMIT 1')
    .get(lessonId, ARCHIVED_REPORT_STAGE);
  if (activeRemaining) return;

  // 先结束演示（广播 + 审计），再清理内存态：直接删 Map 会让客户端卡在演示态。
  clearLessonPresentation(lessonId);
  clearLessonRuntimeState(lessonId);
  try {
    db.prepare('UPDATE students SET locked_lesson_id = NULL WHERE locked_lesson_id = ?').run(lessonId);
  } catch (_) {}
}
