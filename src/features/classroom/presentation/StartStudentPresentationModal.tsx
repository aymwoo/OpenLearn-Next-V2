import { useMemo, useState } from 'react';
import { Presentation, Search, Users, X } from 'lucide-react';

/**
 * 教师指定学生演示的弹窗。
 *
 * 只列出「在线且在当前课节内」的学生：演示依赖该学生当前的课堂界面，
 * 离线或不在课节的学生无法成为广播源。
 */
export function StartStudentPresentationModal({
  open,
  onClose,
  lang,
  students,
  onlineStudentIds,
  activeStudentLessons,
  lessonId,
  onStart,
}: {
  open: boolean;
  onClose: () => void;
  lang: 'zh' | 'en';
  students: { id: string; name?: string }[];
  onlineStudentIds: string[];
  activeStudentLessons: Record<string, string>;
  lessonId: string | null;
  onStart: (studentId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const zh = lang === 'zh';

  const candidates = useMemo(() => {
    if (!lessonId) return [];
    const online = new Set(onlineStudentIds);
    const q = query.trim().toLowerCase();
    return students
      .filter((s) => online.has(s.id) && activeStudentLessons[s.id] === lessonId)
      .filter((s) => !q || (s.name || s.id).toLowerCase().includes(q) || s.id.toLowerCase().includes(q));
  }, [students, onlineStudentIds, activeStudentLessons, lessonId, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[140] flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={zh ? '指定学生演示' : 'Start student presentation'}
        className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-theme bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-theme px-4 py-3">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-main">
              <Presentation size={15} className="text-primary-theme" />
              {zh ? '指定学生演示' : 'Start Student Presentation'}
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              {zh
                ? '演示期间，该学生的白板、翻页与课堂界面将同步给全班；你随时可以停止。'
                : "The student's board, page changes and classroom UI will be mirrored to the class. You can stop at any time."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={zh ? '关闭' : 'Close'}
            className="shrink-0 cursor-pointer rounded-lg p-1 text-subtle hover:bg-surface-secondary hover:text-main"
          >
            <X size={16} />
          </button>
        </div>

        <div className="border-b border-theme px-4 py-2">
          <label className="flex items-center gap-2 rounded-lg border border-theme bg-surface-secondary px-2 py-1.5">
            <Search size={13} className="text-subtle" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={zh ? '搜索学生姓名…' : 'Search student…'}
              className="w-full bg-transparent text-xs text-main outline-none placeholder:text-subtle"
            />
          </label>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {candidates.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center text-xs text-muted">
              <Users size={22} className="text-subtle" />
              <span>
                {zh
                  ? '当前没有在本课节上线的学生。学生进入课堂后才会出现在这里。'
                  : 'No students are online in this lesson yet. They appear here once they enter the classroom.'}
              </span>
            </div>
          ) : (
            <ul className="space-y-1">
              {candidates.map((student) => (
                <li key={student.id}>
                  <button
                    type="button"
                    onClick={() => onStart(student.id)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-transparent px-3 py-2 text-left transition-colors hover:border-primary-theme/30 hover:bg-primary-theme/5"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-theme/10 text-[11px] font-bold text-primary-theme">
                        {(student.name || student.id).slice(0, 1).toUpperCase()}
                      </span>
                      <span className="truncate text-xs font-semibold text-main">{student.name || student.id}</span>
                    </span>
                    <span className="shrink-0 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white">
                      {zh ? '开始演示' : 'Present'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
