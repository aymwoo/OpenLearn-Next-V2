/**
 * 学案内容字段的插件编辑器替换（`xuean.activity.editor.field`）。
 *
 * 宿主在这里完成三件事，插件只负责「一个字段的编辑控件」：
 * 1. 选型：按 `activityType` + `fieldId` 精确匹配，`priority` 大者胜（同值后注册者胜），
 *    多贡献时打一次告警；
 * 2. 回退：插件停用 / 前端报错 / 沙箱视图超时 / 内容过长时一律回退原生编辑器，
 *    插件内未提交的内容不保留（与表单「取消」语义一致）；
 * 3. 协议：inline 插件走受控 `value` + `onChange`；沙箱 `view` 插件通过
 *    `ol-plugin-view` 桥收 `context`（含 `fieldId` / `value`）、发 `field.change`
 *    回写，宿主按 300ms 合并并做长度校验。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePluginHostStore } from '../../../plugin-host/plugin-host-store';
import { NullExtensionComponent } from '../../../plugin-host/plugin-host';
import type { ExtensionPointConfig, XueanActivitySummary } from '../../../plugin-host/types';
import { PluginSandboxIframeView, type PluginHostCallResult } from '../../../components/PluginSandboxIframeView';
import {
  XUEAN_FIELD_MAX_LENGTH,
  XUEAN_FIELD_VIEW_VALUE_LIMIT,
  type XueanEditorFieldId,
} from '../../../../packages/core/activity-contract/editor-fields';

const SLOT = 'xuean.activity.editor.field' as const;
/** 沙箱视图未在此时限内就绪就回退原生编辑器。 */
const READY_TIMEOUT_MS = 8000;
/** 沙箱回写合并窗口：按住键连续输入只触发一次宿主 onChange。 */
const CHANGE_MERGE_MS = 300;
/** 与 `SANDBOX_CONTEXT_BUDGET` 中学案槽位的 64KB 保持一致。 */
const MAX_CONTEXT_BYTES = 64 * 1024;

/** 已告警过的字段冲突，避免每次渲染重复刷日志。 */
const warnedFieldConflicts = new Set<string>();

export interface XueanFieldEditorProps {
  activityType: string;
  fieldId: XueanEditorFieldId;
  /** 字段当前值（受控）。 */
  value: string;
  onChange: (next: string) => void;
  activity: XueanActivitySummary | null;
  lessonId: string;
  lang?: 'zh' | 'en';
  disabled?: boolean;
  ariaLabel?: string;
  /** 字段当前是否已按 Markdown 渲染（插件 `impliesFormat` 建议的提示文案用）。 */
  markdownSelected?: boolean;
  /** 没有可用插件或需要回退时渲染的原生编辑器。 */
  fallback: React.ReactNode;
}

type FieldEditorCandidate = ExtensionPointConfig & {
  activityType?: string;
  fieldId?: string;
  impliesFormat?: 'markdown';
};

function readStringField(source: unknown, key: string): string | null {
  if (!source || typeof source !== 'object') return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function priorityOf(extension: ExtensionPointConfig): number {
  const raw = extension.priority ?? (extension.slotProps as Record<string, unknown> | undefined)?.priority;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

/** 选出该字段唯一的编辑器贡献（`priority` 大者胜，同值后注册者胜）。 */
export function resolveXueanFieldEditor(
  extensions: readonly ExtensionPointConfig[],
  activityType: string,
  fieldId: string,
): { winner: FieldEditorCandidate; candidates: FieldEditorCandidate[] } | null {
  const candidates = extensions.filter((extension) => {
    const declaredType =
      readStringField(extension, 'activityType') ??
      readStringField(extension.slotProps, 'activityType') ??
      (typeof extension.targetType === 'string' ? extension.targetType : null);
    const declaredField =
      readStringField(extension, 'fieldId') ?? readStringField(extension.slotProps, 'fieldId') ?? null;
    return declaredType === activityType && declaredField === fieldId;
  }) as FieldEditorCandidate[];
  if (candidates.length === 0) return null;

  let winner = candidates[0];
  for (const candidate of candidates.slice(1)) {
    if (priorityOf(candidate) >= priorityOf(winner)) winner = candidate;
  }
  return { winner, candidates };
}

/**
 * 沙箱字段编辑器的桥调用处理（纯函数，便于单测）。
 *
 * 只认 `field.ready` 与 `field.change`；值必须是对应的字符串且不超过字段上限，
 * 其余 op 交回宿主通用白名单。
 */
export function applyFieldCall(
  call: { op: string; args: unknown[] },
  handlers: { onReady: () => void; onChange: (next: string) => void },
): PluginHostCallResult {
  const { op, args } = call;
  if (op === 'field.ready') {
    handlers.onReady();
    return { handled: true, value: true };
  }
  if (op === 'field.change') {
    const next = args[0];
    if (typeof next !== 'string') return { handled: true, error: 'field.change 需要字符串参数' };
    if (next.length > XUEAN_FIELD_MAX_LENGTH) {
      return { handled: true, error: `字段内容超过 ${XUEAN_FIELD_MAX_LENGTH} 字符上限` };
    }
    handlers.onChange(next);
    return { handled: true, value: true };
  }
  return { handled: false };
}

/** 字段编辑器崩溃时只让该字段回退到原生输入，不影响整块弹窗。 */
class FieldEditorErrorBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.warn('[xuean.field] 字段编辑器渲染失败，已回退原生编辑器', error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function XueanFieldEditor({
  activityType,
  fieldId,
  value,
  onChange,
  activity,
  lessonId,
  lang = 'zh',
  disabled = false,
  ariaLabel,
  markdownSelected = false,
  fallback,
}: XueanFieldEditorProps) {
  const extensionPoints = usePluginHostStore((s) => s.extensionPoints);
  const pluginErrors = usePluginHostStore((s) => s.pluginErrors);

  const resolved = useMemo(
    () => resolveXueanFieldEditor(extensionPoints.get(SLOT) ?? [], activityType, fieldId),
    [extensionPoints, activityType, fieldId],
  );
  const winner = resolved?.winner ?? null;

  if (resolved && resolved.candidates.length > 1) {
    const detail = resolved.candidates.map((item) => `${item.pluginId}/${item.id}@${priorityOf(item)}`).join(', ');
    const key = `${fieldId}:${detail}`;
    if (!warnedFieldConflicts.has(key)) {
      warnedFieldConflicts.add(key);
      console.warn(
        `[xuean.field] 字段 ${fieldId} 有 ${resolved.candidates.length} 个编辑器贡献，生效 ${resolved.winner.pluginId}/${resolved.winner.id}（priority=${priorityOf(resolved.winner)}）；候选：${detail}`,
      );
    }
  }

  const viewPath = winner
    ? (readStringField(winner.slotProps, 'view') ?? (typeof winner.view === 'string' ? winner.view : null))
    : null;
  const isView = Boolean(viewPath);

  const [ready, setReady] = useState(false);
  const [timedOut, setTimedOut] = useState(false);

  // 换贡献 / 换字段时重置就绪状态，避免上一次的超时判定污染新编辑器。
  const winnerKey = winner ? `${winner.pluginId}/${winner.id}` : '';
  useEffect(() => {
    setReady(false);
    setTimedOut(false);
  }, [winnerKey, fieldId]);

  // 沙箱视图未就绪即回退：插件里未提交的内容本来也不该保留。
  useEffect(() => {
    if (!winner || !isView || ready) return;
    const timer = setTimeout(() => setTimedOut(true), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [winner, isView, ready, fieldId]);

  // 沙箱回写按 300ms 合并；卸载时丢弃未 flush 的中间值（等同取消编辑）。
  const pendingValueRef = useRef<string | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(
    () => () => {
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    },
    [],
  );

  const queueChange = useCallback((next: string) => {
    pendingValueRef.current = next;
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      const pending = pendingValueRef.current;
      pendingValueRef.current = null;
      if (pending != null) onChangeRef.current(pending);
    }, CHANGE_MERGE_MS);
  }, []);

  const handleHostCall = useCallback(
    (call: { op: string; args: unknown[] }) =>
      applyFieldCall(call, { onReady: () => setReady(true), onChange: queueChange }),
    [queueChange],
  );

  const slotProps = {
    activityType,
    fieldId,
    value,
    onChange,
    activity,
    lessonId,
    lang,
    disabled,
    ariaLabel,
  };
  // 沙箱只拿数据（函数会被 sanitizeSandboxContext 剥离）。
  const sandboxContext = { activityType, fieldId, value, activity, lessonId, lang, disabled, ariaLabel };

  if (!winner) return <>{fallback}</>;

  const tooLong = isView && value.length > XUEAN_FIELD_VIEW_VALUE_LIMIT;
  const pluginFailed = pluginErrors.has(winner.pluginId);
  const hint = tooLong
    ? lang === 'zh'
      ? '内容过长，已使用内置编辑器'
      : 'Content is too long — using the built-in editor'
    : timedOut
      ? lang === 'zh'
        ? '插件编辑器加载超时，已回退内置编辑器'
        : 'Plugin editor timed out — fell back to the built-in editor'
      : pluginFailed
        ? lang === 'zh'
          ? '插件前端不可用，已回退内置编辑器'
          : 'Plugin frontend unavailable — fell back to the built-in editor'
        : null;

  if (tooLong || timedOut || pluginFailed) {
    return (
      <>
        {fallback}
        {hint ? <p className="text-[10px] text-amber-600">{hint}</p> : null}
      </>
    );
  }

  const suggestsMarkdown = winner.impliesFormat === 'markdown' || winner.slotProps?.impliesFormat === 'markdown';
  const formatHint =
    suggestsMarkdown && !markdownSelected ? (
      <p className="text-[10px] text-muted">
        {lang === 'zh'
          ? '该编辑器建议此字段按 Markdown 渲染，保存前可勾选下方开关。'
          : 'This editor suggests Markdown rendering — enable the toggle below before saving.'}
      </p>
    ) : null;

  const PluginEditor: React.ComponentType<Record<string, unknown>> | null =
    typeof winner.component === 'function' && winner.component !== NullExtensionComponent
      ? (winner.component as React.ComponentType<Record<string, unknown>>)
      : null;

  return (
    <FieldEditorErrorBoundary fallback={fallback}>
      <div className="space-y-1">
        {isView && viewPath ? (
          <div className="h-64 w-full overflow-hidden rounded-lg border border-theme">
            <PluginSandboxIframeView
              pluginId={winner.pluginId}
              view={viewPath}
              label={winner.label || fieldId}
              slot={SLOT}
              lessonId={lessonId}
              sandboxContext={sandboxContext}
              maxContextBytes={MAX_CONTEXT_BYTES}
              onHostCall={handleHostCall}
              onReady={() => setReady(true)}
              locked={disabled}
            />
          </div>
        ) : PluginEditor ? (
          <PluginEditor {...slotProps} />
        ) : (
          fallback
        )}
        {formatHint}
      </div>
    </FieldEditorErrorBoundary>
  );
}
