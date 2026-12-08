/**
 * 三态开放状态控件（Issue IL160Z）。
 * 遵循 modern-web-guidance：优先原生表单/按钮元素，不自定义 ARIA 状态；
 * 屏幕阅读器专用标签用 sr-only，可见文字包含在可访问名称中；不禁用原生焦点环。
 */
import { Lock, RotateCcw, Unlock } from 'lucide-react';
import type { OpenStateValue } from '../services/openStateService.js';

const LABELS = {
  follow: { zh: '跟随课堂', en: 'Follow class' },
  open: { zh: '允许进入', en: 'Open' },
  closed: { zh: '暂停进入', en: 'Closed' },
} as const;

export function OpenStateSelect({
  lang,
  value,
  onChange,
  disabled = false,
  label,
}: {
  lang: string;
  value: OpenStateValue;
  onChange: (value: OpenStateValue) => void;
  disabled?: boolean;
  label: string;
}) {
  const zh = lang === 'zh';
  return (
    <label className="inline-flex items-center rounded border border-theme/40 bg-surface/60 px-0.5">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as OpenStateValue)}
        className="bg-transparent text-[10px] text-muted py-0.5 cursor-pointer max-w-[5.5rem]"
      >
        {(['follow', 'open', 'closed'] as const).map((option) => (
          <option key={option} value={option}>
            {zh ? LABELS[option].zh : LABELS[option].en}
          </option>
        ))}
      </select>
    </label>
  );
}

export function OpenStateBulkControls({
  lang,
  counts,
  onOpenAll,
  onCloseAll,
  onReset,
  disabled = false,
}: {
  lang: string;
  counts: { follow: number; open: number; closed: number };
  onOpenAll: () => void;
  onCloseAll: () => void;
  onReset: () => void;
  disabled?: boolean;
}) {
  const zh = lang === 'zh';
  const buttonClass =
    'p-1 rounded-md text-muted hover:text-main hover:bg-surface border border-theme/40 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
  return (
    <div
      role="group"
      aria-label={zh ? '开放状态批量操作' : 'Open state batch actions'}
      className="flex items-center gap-0.5 shrink-0"
    >
      <span className="text-[10px] text-muted whitespace-nowrap font-medium" aria-hidden="true">
        {`${zh ? '跟' : 'F'}${counts.follow} ${zh ? '开' : 'O'}${counts.open} ${zh ? '关' : 'C'}${counts.closed}`}
      </span>
      <button
        type="button"
        onClick={onOpenAll}
        disabled={disabled}
        title={zh ? '全部打开' : 'Open all'}
        aria-label={zh ? '全部打开' : 'Open all'}
        className={buttonClass}
      >
        <Unlock size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onCloseAll}
        disabled={disabled}
        title={zh ? '全部关闭' : 'Close all'}
        aria-label={zh ? '全部关闭' : 'Close all'}
        className={buttonClass}
      >
        <Lock size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onReset}
        disabled={disabled}
        title={zh ? '恢复跟随' : 'Reset to follow'}
        aria-label={zh ? '恢复跟随' : 'Reset to follow'}
        className={buttonClass}
      >
        <RotateCcw size={13} aria-hidden="true" />
      </button>
    </div>
  );
}
