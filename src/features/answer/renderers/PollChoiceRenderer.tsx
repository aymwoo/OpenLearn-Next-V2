import { CheckCircle2, Sparkles } from 'lucide-react';
import type { AnswerHostProps } from '../AnswerHost';

/**
 * 投票渲染器（choice）。
 *
 * 视觉与行为必须与阶段 3 之前的浮层卡片完全一致：同一 `data-testid`、同样的
 * 「已提交」态与禁用逻辑；差异只在提交入口收敛到宿主传入的 `onSubmit`。
 */
export function PollChoiceRenderer({ activity, lang, submitted = false, onSubmit }: AnswerHostProps) {
  const options = activity.options && activity.options.length > 0 ? activity.options : ['A', 'B', 'C', 'D'];
  return (
    <div
      data-testid="student-quick-poll-card"
      className="fixed bottom-20 right-6 z-50 bg-surface rounded-2xl border border-amber-500/40 p-5 shadow-2xl w-80 flex flex-col gap-3 animate-slide-up"
    >
      <div className="flex items-center justify-between border-b border-border/60 pb-2">
        <span className="text-xs font-extrabold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
          <Sparkles size={14} />
          {lang === 'zh' ? '极速答题进行中' : 'Quick Poll Active'}
        </span>
        {submitted && (
          <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-bold flex items-center gap-1">
            <CheckCircle2 size={12} />
            {lang === 'zh' ? '已提交' : 'Submitted'}
          </span>
        )}
      </div>

      <p className="font-bold text-sm text-foreground">{activity.title}</p>

      <div className="grid grid-cols-2 gap-2 mt-1">
        {options.map((opt) => {
          const isSelected = activity.selectedKey === opt;
          return (
            <button
              key={opt}
              disabled={submitted}
              onClick={() => void onSubmit?.(opt, opt)}
              className={`p-3 rounded-xl font-bold text-center text-sm transition-all cursor-pointer ${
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
    </div>
  );
}
