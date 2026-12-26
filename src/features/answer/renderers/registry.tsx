import type { ReactNode } from 'react';
import type { AnswerHostProps } from '../AnswerHost';
import { PollChoiceRenderer } from './PollChoiceRenderer';
import { ExitTicketRenderer } from './ExitTicketRenderer';
import { QuizRenderer } from './QuizRenderer';

/**
 * 学生端渲染器目录。
 *
 * 阶段 3 只有内置渲染器：`poll`（choice）与 `exit_ticket`（scale/text）；
 * 阶段 4 补 `quiz`（白板随堂测独立渲染器）。
 * 阶段 5 的插件 sandbox 渲染器会通过 `registerAnswerRenderer` 追加，宿主代码不变。
 * 未注册的适配器返回 `null`，由 `AnswerHost` 回退到宿主提供的旧 UI。
 */
export type AnswerRendererComponent = (props: AnswerHostProps) => ReactNode;

const renderers = new Map<string, AnswerRendererComponent>();

export function registerAnswerRenderer(adapter: string, renderer: AnswerRendererComponent): void {
  renderers.set(adapter, renderer);
}

export function resolveAnswerRenderer(adapter: string): AnswerRendererComponent | null {
  return renderers.get(adapter) ?? null;
}

/** 仅测试使用：清空目录（再按需注册）。 */
export function resetAnswerRenderersForTests(): void {
  renderers.clear();
}

registerAnswerRenderer('poll', PollChoiceRenderer);
registerAnswerRenderer('exit_ticket', ExitTicketRenderer);
registerAnswerRenderer('quiz', QuizRenderer);
