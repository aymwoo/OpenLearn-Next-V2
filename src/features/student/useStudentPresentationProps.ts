import { usePresentationStore } from '../../store/presentationStore';
import { useLessonWhiteboardWrites, type WhiteboardWriteToast } from '../whiteboard/hooks/useLessonWhiteboardWrites';

/**
 * 学生端「演示 / 跟随」的共享派生。
 *
 * 白板壳与交互面板都要用同一份判断：
 * - isPresenter：自己是当前演示者 → 解锁白板写权限、翻页广播、全屏广播；
 * - isFollowing：其他学生在演示 → 强制只读并跟随广播；
 * - page：演示者当前页，白板卸载后重挂时作为 initialPage 恢复。
 */
export function useStudentPresentationProps(options: {
  lessonId: string | null;
  activeStudentId: string | null;
  fetchElements: (lessonId: string) => void;
  addToast?: WhiteboardWriteToast;
  lang: 'zh' | 'en';
}) {
  const { lessonId, activeStudentId, fetchElements, addToast, lang } = options;
  const active = usePresentationStore((s) => s.active);
  const presenter = usePresentationStore((s) => s.presenter);
  const page = usePresentationStore((s) => s.page);

  const isPresenter = !!(active && activeStudentId && presenter?.studentId === activeStudentId);
  const isFollowing = active && !isPresenter;

  const writes = useLessonWhiteboardWrites({ lessonId, fetchElements, addToast, lang });

  return { active, presenter, page, isPresenter, isFollowing, writes };
}
