import React, { useEffect, useRef, useState } from 'react';
import { resolveAnswerRenderer } from './renderers/registry';

/**
 * 统一作答壳（阶段 3 起；阶段 5 增加插件 sandbox 分支）。
 *
 * - 内置题型：按适配器选择本地渲染器；
 * - 插件题型（`plugin:<manifestId>:<type>`）：渲染沙箱 iframe，只接受白名单消息
 *   `answer:submit`，其余消息一律丢弃；`sandbox="allow-scripts"` 且**不给**
 *   `allow-same-origin`，因此插件拿不到宿主 DOM / localStorage / cookie。
 *
 * 开关：`VITE_ANSWER_HOST=0` 或 `answerChannel.read !== 'unified'` 时，宿主完全
 * 不渲染本组件（走旧 UI），保证默认行为与现状一致、可原路回退。
 */

export interface AnswerHostActivity {
  /** 旧通道主键（pollId / classroomSessionId / elementId）；阶段 3 只用于定位。 */
  id: string;
  /** 适配器 id：`poll` / `exit_ticket` / `quiz` / `plugin:<id>:<type>`。 */
  adapter: string;
  title: string;
  status?: string;
  /** choice 类渲染器的选项（投票）。 */
  options?: readonly string[];
  /** 当前已选项（受控展示，提交仍由宿主状态驱动）。 */
  selectedKey?: string | null;
  /** 插件沙箱入口（站内相对路径）；仅插件题型使用。 */
  rendererUrl?: string | null;
  /** 传给插件沙箱的活动配置（不含答案键）。 */
  config?: Readonly<Record<string, unknown>>;
}

export interface AnswerHostProps {
  activity: AnswerHostActivity;
  lang: 'zh' | 'en';
  /** 宿主已有的「已提交」状态；避免重复提交。 */
  submitted?: boolean;
  /** 统一提交入口：`itemKey` 为旧通道的稳定键（投票的选项值等）。 */
  onSubmit?: (itemKey: string, value?: unknown) => void | Promise<void>;
  /** 渲染器专用参数（阶段 3：通票沿用旧弹窗的全部 props）。 */
  rendererProps?: Record<string, unknown>;
  /** 找不到渲染器时的兜底（保持旧 UI，而不是空白）。 */
  fallback?: React.ReactNode;
}

export type AnswerRenderer = (props: AnswerHostProps) => React.ReactNode;

/** 插件消息白名单：只认 `answer:submit`，且 `itemKey` 必须是字符串。 */
function parsePluginSubmitMessage(event: MessageEvent): { itemKey: string; value: unknown } | null {
  const data = event.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if ((data as { type?: unknown }).type !== 'answer:submit') return null;
  const itemKey = (data as { itemKey?: unknown }).itemKey;
  if (typeof itemKey !== 'string' || !itemKey) return null;
  return { itemKey, value: (data as { value?: unknown }).value };
}

/**
 * 插件渲染沙箱：不加载宿主脚本、不共享 origin；父页面只通过 postMessage 交互。
 */
function PluginAnswerRenderer({ activity, submitted, onSubmit, fallback }: AnswerHostProps): React.ReactElement {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const message = event.data;
      if (message && typeof message === 'object' && (message as { type?: unknown }).type === 'answer:ready') {
        setReady(true);
        return;
      }
      const parsed = parsePluginSubmitMessage(event);
      if (!parsed) return;
      void submitRef.current?.(parsed.itemKey, parsed.value);
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  useEffect(() => {
    if (!ready) return;
    frameRef.current?.contentWindow?.postMessage(
      {
        type: 'answer:init',
        activity: {
          id: activity.id,
          title: activity.title,
          status: activity.status ?? null,
          config: activity.config ?? {},
          submitted: submitted === true,
        },
      },
      '*',
    );
  }, [ready, activity.id, activity.title, activity.status, activity.config, submitted]);

  if (!activity.rendererUrl) return <>{fallback ?? null}</>;
  return (
    <iframe
      ref={frameRef}
      data-testid="answer-plugin-sandbox"
      title={activity.title}
      src={activity.rendererUrl}
      sandbox="allow-scripts"
      className="w-full min-h-64 rounded-2xl border border-border bg-surface"
    />
  );
}

export function AnswerHost(props: AnswerHostProps): React.ReactElement {
  if (props.activity.adapter.startsWith('plugin:')) return <PluginAnswerRenderer {...props} />;
  const renderer = resolveAnswerRenderer(props.activity.adapter);
  if (!renderer) return <>{props.fallback ?? null}</>;
  return <>{renderer(props)}</>;
}
