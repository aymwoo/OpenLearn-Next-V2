import { useCallback } from 'react';
import { getOptionalSocket } from '../../../services/socket-service';
import { usePresentationStore } from '../../../store/presentationStore';

/**
 * 教师端的「学生演示」控制。
 *
 * 只负责发起 / 停止与读取服务端广播状态；真正的权限判定在服务端租约里。
 */
export function useStudentPresentationControl(options: {
  selectedLesson: string | null;
  classId: string | null;
  lang: string;
  addToast: (title: string, message: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}) {
  const { selectedLesson, classId, lang, addToast } = options;
  const active = usePresentationStore((s) => s.active);
  const presenter = usePresentationStore((s) => s.presenter);

  const start = useCallback(
    (studentId: string, done?: (ok: boolean, error?: string) => void) => {
      const socket = getOptionalSocket();
      if (!socket || !selectedLesson) {
        done?.(false, 'lesson unavailable');
        return;
      }
      socket.emit(
        'teacher-start-student-presentation',
        { lessonId: selectedLesson, classId, studentId },
        (res: { ok?: boolean; error?: string } | undefined) => {
          if (!res?.ok) {
            addToast(
              lang === 'zh' ? '无法开始学生演示' : 'Cannot start presentation',
              res?.error || (lang === 'zh' ? '请稍后重试。' : 'Please retry.'),
              'warning',
            );
            done?.(false, res?.error);
            return;
          }
          done?.(true);
        },
      );
    },
    [selectedLesson, classId, lang, addToast],
  );

  const stop = useCallback(() => {
    const socket = getOptionalSocket();
    if (!socket || !selectedLesson) return;
    socket.emit(
      'teacher-stop-student-presentation',
      { lessonId: selectedLesson },
      (res: { ok?: boolean; error?: string } | undefined) => {
        if (!res?.ok) {
          addToast(
            lang === 'zh' ? '无法停止学生演示' : 'Cannot stop presentation',
            res?.error || (lang === 'zh' ? '请稍后重试。' : 'Please retry.'),
            'warning',
          );
        }
      },
    );
  }, [selectedLesson, lang, addToast]);

  return { active, presenter, start, stop };
}
