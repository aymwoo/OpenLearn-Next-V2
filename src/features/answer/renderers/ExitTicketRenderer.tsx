import React from 'react';
import { AdaptiveExitTicketModal } from '../../classroom/exit-ticket/AdaptiveExitTicketModal';
import type { AnswerHostProps } from '../AnswerHost';

type ExitTicketModalProps = React.ComponentProps<typeof AdaptiveExitTicketModal>;

/**
 * 结课通票渲染器。
 *
 * 通票的表单与提交流程都在旧弹窗内（`AdaptiveExitTicketModal` 自带评分、核心题、
 * 挑战题与提交端点），阶段 3 不在渲染器里重写这份交互 —— 渲染器只负责把宿主传入的
 * 完整 props 原样交给旧弹窗，保证开关打开后的行为与现状逐项一致。
 */
export function ExitTicketRenderer({ rendererProps }: AnswerHostProps) {
  const config = (rendererProps?.exitTicket ?? {}) as ExitTicketModalProps;
  return <AdaptiveExitTicketModal {...config} />;
}
