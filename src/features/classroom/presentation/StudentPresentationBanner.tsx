import { getOptionalSocket } from '../../../services/socket-service';
import { usePresentationStore } from '../../../store/presentationStore';

/**
 * 学生端的演示 / 跟随横幅。
 *
 * 演示者：明确告知正在向全班同步，并提供主动结束入口（同意与控制权）。
 * 跟随者：提示当前内容来自同学演示，而不是教师。
 */
export function StudentPresentationBanner({
  activeStudentId,
  lang,
}: {
  activeStudentId: string | null;
  lang: 'zh' | 'en';
}) {
  const active = usePresentationStore((s) => s.active);
  const presenter = usePresentationStore((s) => s.presenter);
  const page = usePresentationStore((s) => s.page);
  const lessonId = usePresentationStore((s) => s.lessonId);

  if (!active || !presenter) return null;

  const zh = lang === 'zh';
  const isPresenter = !!activeStudentId && presenter.studentId === activeStudentId;

  const stopPresenting = () => {
    if (!lessonId) return;
    getOptionalSocket()?.emit('presenter-stop', { lessonId });
  };

  return (
    <div
      data-testid="student-presentation-banner"
      data-presenter={isPresenter ? 'self' : 'following'}
      role="status"
      aria-live="polite"
      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${
        isPresenter ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-sky-300 bg-sky-50 text-sky-800'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex h-2 w-2 shrink-0 animate-pulse rounded-full bg-current" />
        <span className="truncate">
          {isPresenter
            ? zh
              ? '你正在向全班演示'
              : 'You are presenting to the class'
            : zh
              ? `正在观看 ${presenter.studentName} 演示`
              : `Watching ${presenter.studentName}'s presentation`}
        </span>
        {page !== null && (
          <span className="shrink-0 rounded-md bg-white/60 px-1.5 py-0.5 font-mono text-[10px]">
            {zh ? `第 ${page + 1} 页` : `Page ${page + 1}`}
          </span>
        )}
      </div>
      {isPresenter ? (
        <button
          type="button"
          onClick={stopPresenting}
          className="shrink-0 cursor-pointer rounded-lg border border-emerald-400 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-700 transition-colors hover:bg-emerald-100"
        >
          {zh ? '结束演示' : 'Stop presenting'}
        </button>
      ) : (
        <span className="shrink-0 text-[10px] font-medium opacity-70">{zh ? '跟随中' : 'Following'}</span>
      )}
    </div>
  );
}
