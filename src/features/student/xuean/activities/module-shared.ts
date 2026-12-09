/**
 * 学生端活动模块的公共契约与提交封装。
 */
import { postActivityProgress } from '../../../../services/lessonActivitiesService.js';
import type { ActivitySubmission } from '../../../../services/lessonActivitiesService.js';

export interface StudentActivityModuleProps {
  activity: {
    id: string;
    lesson_id?: string;
    title: string;
    config_json?: string | null;
  };
  progress?: {
    status: string;
    submission_json?: string | null;
  };
  lang?: 'zh' | 'en';
  /** 只读展示（IL19AU）：隐藏提交入口、禁用输入控件，不回写进度。 */
  readOnly?: boolean;
  /** 课堂活动运行实例 id（Issue IL1C2T）：提交时带上以校验运行窗口。 */
  runId?: string;
  onProgressUpdated?: () => void;
  onActivityProgressReported?: (info: { activityId: string; status: string }) => void;
}

export async function submitActivityModule(
  activityId: string,
  submission: ActivitySubmission,
  callbacks: {
    onProgressUpdated?: () => void;
    onActivityProgressReported?: (info: { activityId: string; status: string }) => void;
  },
  options: { runId?: string } = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await postActivityProgress(activityId, {
    status: 'submitted',
    progressPercent: 100,
    submission,
    ...(options.runId ? { runId: options.runId } : {}),
  });
  if (!res.ok) {
    const message = (res.error as { error?: string })?.error;
    return { ok: false, error: message || '提交失败，请稍后重试' };
  }
  callbacks.onProgressUpdated?.();
  callbacks.onActivityProgressReported?.({ activityId, status: 'submitted' });
  return { ok: true };
}

export function isActivityDone(progress?: { status: string }): boolean {
  return progress?.status === 'submitted' || progress?.status === 'graded';
}
