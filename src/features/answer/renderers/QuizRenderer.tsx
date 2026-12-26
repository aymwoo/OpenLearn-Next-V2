import { CheckCircle2, HelpCircle } from 'lucide-react';
import type { AnswerHostProps } from '../AnswerHost';

/**
 * 白板随堂测渲染器（quiz，阶段 4）。
 *
 * 随堂测此前只有旧浮层内联渲染，没有独立渲染器；这里按投票渲染器的同一视觉口径
 * 抽出一份，供 `AnswerHost` 在 `adapter='quiz'` 时选择。
 *
 * 边界：渲染器只负责「题干 + 选项 + 已提交态」，判分与 `correctIndex` 回传仍由旧
 * 提交端点决定；`onSubmit` 的 `itemKey` 传选项下标字符串（与旧接口 `answer` 对齐）。
 */
export function QuizRenderer({ activity, lang, submitted = false, onSubmit }: AnswerHostProps) {
  const options = activity.options && activity.options.length > 0 ? activity.options : [];
  return (
    <div
      data-testid="student-whiteboard-quiz-card"
      className="fixed bottom-20 right-6 z-50 bg-surface rounded-2xl border border-sky-500/40 p-5 shadow-2xl w-80 flex flex-col gap-3 animate-slide-up"
    >
      <div className="flex items-center justify-between border-b border-border/60 pb-2">
        <span className="text-xs font-extrabold text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
          <HelpCircle size={14} />
          {lang === 'zh' ? '随堂测进行中' : 'Whiteboard Quiz'}
        </span>
        {submitted && (
          <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-bold flex items-center gap-1">
            <CheckCircle2 size={12} />
            {lang === 'zh' ? '已提交' : 'Submitted'}
          </span>
        )}
      </div>

      <p className="font-bold text-sm text-foreground">{activity.title}</p>

      {options.length === 0 ? (
        <p className="text-xs text-muted">{lang === 'zh' ? '题目暂不可作答' : 'No options available'}</p>
      ) : (
        <div className="flex flex-col gap-2 mt-1">
          {options.map((opt, index) => {
            const key = String(index);
            const isSelected = activity.selectedKey === key;
            return (
              <button
                key={key}
                disabled={submitted}
                onClick={() => void onSubmit?.(key, index)}
                className={`p-3 rounded-xl font-bold text-left text-sm transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-primary-solid text-white ring-2 ring-primary-theme shadow-md scale-95'
                    : submitted
                      ? 'bg-surface-secondary text-muted opacity-60 cursor-not-allowed'
                      : 'bg-surface-secondary hover:bg-primary-theme/10 hover:border-primary-theme border border-border text-foreground'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
