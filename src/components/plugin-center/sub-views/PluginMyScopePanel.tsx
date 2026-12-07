/**
 * PluginMyScopePanel — 教师「我的插件」子视图（Issue IL0WSX / F-0028）。
 *
 * 只展示服务端投影的个人启用偏好：缺行 = 继承全局；全局停用的插件
 * 显示「管理员已停用」且开关禁用。切换只影响当前教师，不触碰全局生命周期。
 *
 * 开关采用原生 `<input type="checkbox" switch>`；该属性在部分浏览器仍属
 * Limited availability，故按 modern-web-guidance 的 switch 指南做特性检测，
 * 仅在缺失时按需加载 polyfill。课堂进行中的切换走原生 `<dialog>` 二次确认。
 */

import React, { useId, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Puzzle, RefreshCw } from 'lucide-react';
import type { Language, MyPluginScopeItem } from '../types';

interface PluginMyScopePanelProps {
  lang: Language;
  items: MyPluginScopeItem[];
  loading?: boolean;
  classroomInProgress?: boolean;
  onSetScope: (pluginId: string, enabled: boolean) => Promise<void> | void;
  onRefresh?: () => Promise<void> | void;
}

let switchPolyfillRequested = false;
function ensureSwitchPolyfill(): void {
  if (typeof window === 'undefined' || switchPolyfillRequested) return;
  switchPolyfillRequested = true;
  if (!('switch' in HTMLInputElement.prototype)) {
    void import('input-switch-polyfill');
  }
}

export function PluginMyScopePanel({
  lang,
  items,
  loading,
  classroomInProgress,
  onSetScope,
  onRefresh,
}: PluginMyScopePanelProps) {
  const zh = lang === 'zh';
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState<{ item: MyPluginScopeItem; enabled: boolean } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string>('');

  ensureSwitchPolyfill();

  const apply = async (item: MyPluginScopeItem, enabled: boolean) => {
    setBusyId(item.id);
    setError('');
    try {
      await onSetScope(item.id, enabled);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const requestToggle = (item: MyPluginScopeItem, enabled: boolean) => {
    if (item.globalStatus !== 'active') return;
    if (classroomInProgress) {
      setPending({ item, enabled });
      dialogRef.current?.showModal();
      return;
    }
    void apply(item, enabled);
  };

  const handleDialogClose = () => {
    const dlg = dialogRef.current;
    const value = dlg?.returnValue ?? '';
    if (dlg) dlg.returnValue = '';
    if (value === 'confirm' && pending) void apply(pending.item, pending.enabled);
    setPending(null);
  };

  return (
    <div className="flex-1 overflow-y-auto bg-gray-50/30 p-6">
      <style>{`
        dialog:modal { overscroll-behavior: contain; }
        dialog::backdrop { overflow: hidden; overscroll-behavior: contain; }
        input[type="checkbox"][switch] {
          accent-color: #4f46e5;
          margin: 0;
          cursor: pointer;
          width: 1.15rem;
          height: 1.15rem;
        }
        input[type="checkbox"][switch]:focus-visible {
          outline: 3px solid #d35400;
          outline-offset: 4px;
        }
        input[type="checkbox"][switch]:disabled { cursor: not-allowed; opacity: 0.55; }
      `}</style>

      <div className="flex items-start justify-between gap-4 mb-5">
        <div>
          <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
            <Puzzle size={18} className="text-indigo-600" />
            {zh ? '我的插件（个人启用）' : 'My Plugins (personal enablement)'}
          </h3>
          <p className="text-xs text-gray-600 mt-1.5 max-w-2xl">
            {zh
              ? '这里的开关只影响你自己，不会影响其他教师或管理员。全局停用的插件无法在这里启用；个人开关不会绕过插件的能力与网络授权审批。'
              : 'These switches affect only you — other teachers and administrators are unaffected. Plugins disabled globally cannot be enabled here; personal switches never bypass capability or network approvals.'}
          </p>
        </div>
        {onRefresh && (
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="shrink-0 flex items-center gap-1.5 text-xs font-medium border border-gray-200 bg-white rounded-lg px-3 py-1.5 text-gray-700 hover:bg-gray-50 cursor-pointer"
          >
            <RefreshCw size={13} /> {zh ? '刷新' : 'Refresh'}
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="mb-4 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-gray-500 py-10 justify-center">
          <Loader2 size={16} className="animate-spin" /> {zh ? '加载中…' : 'Loading…'}
        </div>
      ) : items.length === 0 ? (
        <p className="text-sm text-gray-500 py-10 text-center">
          {zh ? '暂无全局已安装的插件。' : 'No globally installed plugins yet.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const globallyDisabled = item.globalStatus !== 'active';
            const checked = item.userEnabled ?? item.effective;
            const busy = busyId === item.id;
            return (
              <li
                key={item.id}
                className="flex items-center justify-between gap-4 border border-gray-200 bg-white rounded-xl px-4 py-3 shadow-sm"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-900 truncate">{item.name}</p>
                  <p className="text-[11px] text-gray-500 truncate">{item.manifestId}</p>
                  {globallyDisabled && (
                    <p className="text-[11px] text-amber-700 flex items-center gap-1 mt-1">
                      <AlertTriangle size={12} />
                      {zh
                        ? '管理员已停用（个人开关不可用）'
                        : 'Disabled by administrator (personal switch unavailable)'}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {busy && <Loader2 size={14} className="animate-spin text-indigo-600" aria-hidden="true" />}
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      {...({ switch: '' } as unknown as Record<string, string>)}
                      checked={checked}
                      disabled={globallyDisabled || busy}
                      onChange={(e) => requestToggle(item, e.target.checked)}
                      aria-label={`${item.name}: ${zh ? '个人启用' : 'personal enablement'}`}
                    />
                    <span className="text-xs text-gray-700">
                      {globallyDisabled
                        ? zh
                          ? '已停用'
                          : 'Disabled'
                        : checked
                          ? zh
                            ? '已启用'
                            : 'Enabled'
                          : zh
                            ? '已停用'
                            : 'Disabled'}
                    </span>
                  </label>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onClose={handleDialogClose}
        className="rounded-2xl border border-gray-200 bg-white p-6 shadow-xl max-w-md w-[calc(100%-2rem)] text-gray-900"
      >
        <h2 id={titleId} className="text-lg font-bold mb-2">
          {zh ? '确认切换插件启用状态？' : 'Confirm plugin enablement change?'}
        </h2>
        <p className="text-sm text-gray-600 mb-5">
          {zh
            ? `课堂正在进行中，切换「${pending?.item.name ?? ''}」可能导致已打开的插件面板失效。确定要继续吗？`
            : `A class is in progress. Changing "${pending?.item.name ?? ''}" may close open plugin panels. Continue?`}
        </p>
        <form method="dialog" className="flex justify-end gap-2">
          <button
            value="cancel"
            autoFocus
            className="px-4 py-2 text-sm border border-gray-300 rounded-lg bg-white hover:bg-gray-50 cursor-pointer"
          >
            {zh ? '取消' : 'Cancel'}
          </button>
          <button
            value="confirm"
            className="px-4 py-2 text-sm rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
          >
            {zh ? '确认切换' : 'Confirm'}
          </button>
        </form>
      </dialog>
    </div>
  );
}
