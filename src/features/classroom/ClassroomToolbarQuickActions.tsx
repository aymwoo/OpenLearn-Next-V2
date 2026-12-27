import React from 'react';
import { ExtensionPointRenderer } from '../../plugin-host/extension-point-renderer';
import { useClassroomToolbarVisibility } from './classroomToolbarVisibility';

/** 「快捷工具」分组的处理函数集合：由授课页注入，面板负责渲染（Issue IL67I4）。 */
export interface ClassroomQuickActionHandlers {
  onOpenDiagnosticCenter: () => void;
  onOpenMasteryPrediction: () => void;
  onOpenGroupCollab: () => void;
  onOpenShowcaseDiff: () => void;
  onOpenPeerReviewShowcase?: () => void;
  onOpenParentNotification: () => void;
  onOpenMacroRunner: () => void;
  onOpenHardwareSettings: () => void;
}

export interface ClassroomToolbarQuickActionsProps extends ClassroomQuickActionHandlers {
  lang: 'zh' | 'en';
  selectedLesson: string | null;
}

/**
 * 课堂「快捷工具」分组（原顶栏平铺的 9 个图标按钮）。
 *
 * 顶栏只保留常驻核心操作，这些次级工具统一收进「课堂工具」面板，
 * 保证同一功能只有一个主入口；插件扩展点默认也归入本分组，
 * 教师置顶后的插件条目由顶栏常驻区渲染，这里不再重复出现。
 */
export function ClassroomToolbarQuickActions({
  lang,
  onOpenDiagnosticCenter,
  onOpenMasteryPrediction,
  onOpenGroupCollab,
  onOpenShowcaseDiff,
  onOpenPeerReviewShowcase,
  onOpenParentNotification,
  onOpenMacroRunner,
  onOpenHardwareSettings,
  selectedLesson,
}: ClassroomToolbarQuickActionsProps) {
  const { isEnabled, pinnedPlugins } = useClassroomToolbarVisibility();
  return (
    <div
      data-testid="classroom-quick-actions"
      className="flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label={lang === 'zh' ? '课堂快捷工具' : 'Classroom quick actions'}
    >
      {isEnabled('diagnostic_center') && (
        <button
          onClick={onOpenDiagnosticCenter}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 transition-all cursor-pointer shadow-2xs text-xs font-semibold"
          title={lang === 'zh' ? '课堂异常告警中心' : 'Diagnostic Center'}
          aria-label={lang === 'zh' ? '课堂异常告警中心' : 'Diagnostic Center'}
        >
          <span aria-hidden="true">⚠️</span>
          <span>{lang === 'zh' ? '告警中心' : 'Alerts'}</span>
        </button>
      )}
      {isEnabled('mastery_prediction') && (
        <button
          onClick={onOpenMasteryPrediction}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 transition-all cursor-pointer shadow-2xs text-xs font-semibold"
          title={lang === 'zh' ? 'AI 实时学情预测' : 'AI Mastery Prediction'}
          aria-label={lang === 'zh' ? 'AI 实时学情预测' : 'AI Mastery Prediction'}
        >
          <span aria-hidden="true">🧠</span>
          <span>{lang === 'zh' ? '学情预测' : 'Mastery'}</span>
        </button>
      )}
      {isEnabled('group_collab') && (
        <button
          onClick={onOpenGroupCollab}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 transition-all cursor-pointer shadow-2xs text-xs font-semibold"
          title={lang === 'zh' ? '随堂小组协作与画廊互评展台 (Jigsaw & Gallery Walk)' : 'Group Collab & Gallery Walk'}
          aria-label={
            lang === 'zh' ? '随堂小组协作与画廊互评展台 (Jigsaw & Gallery Walk)' : 'Group Collab & Gallery Walk'
          }
        >
          <span aria-hidden="true">👥</span>
          <span>{lang === 'zh' ? '小组协作' : 'Groups'}</span>
        </button>
      )}
      {isEnabled('showcase_diff') && (
        <button
          onClick={onOpenShowcaseDiff}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-purple-50 text-purple-700 hover:bg-purple-100 border border-purple-200 transition-all cursor-pointer shadow-2xs text-xs font-semibold"
          title={
            lang === 'zh'
              ? '优秀作业 / 屏幕一键多屏对比投屏批注 (Showcase & Dual-Screen Diff)'
              : 'Showcase & Multi-Screen Diff'
          }
          aria-label={
            lang === 'zh'
              ? '优秀作业 / 屏幕一键多屏对比投屏批注 (Showcase & Dual-Screen Diff)'
              : 'Showcase & Multi-Screen Diff'
          }
        >
          <span aria-hidden="true">🔍</span>
          <span>{lang === 'zh' ? '多屏对比' : 'Diff'}</span>
        </button>
      )}
      {onOpenPeerReviewShowcase && isEnabled('peer_review') && (
        <button
          id="btn-open-peer-review-showcase"
          onClick={onOpenPeerReviewShowcase}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200 transition-all cursor-pointer shadow-2xs text-xs font-semibold"
          title={lang === 'zh' ? '全班大屏作业互评与协同赏析秀场 (Peer Review & Showcase)' : 'Peer Review & Showcase'}
          aria-label={
            lang === 'zh' ? '全班大屏作业互评与协同赏析秀场 (Peer Review & Showcase)' : 'Peer Review & Showcase'
          }
        >
          <span aria-hidden="true">🌟</span>
          <span>{lang === 'zh' ? '互评赏析' : 'Peer Review'}</span>
        </button>
      )}
      {isEnabled('parent_notification') && (
        <button
          onClick={onOpenParentNotification}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200 transition-all cursor-pointer shadow-2xs text-xs font-semibold"
          title={lang === 'zh' ? '家校通知生成器（课中预生成可在下课期间直接复制）' : 'Parent Notification'}
          aria-label={lang === 'zh' ? '家校通知生成器（课中预生成可在下课期间直接复制）' : 'Parent Notification'}
        >
          <span aria-hidden="true">✉️</span>
          <span>{lang === 'zh' ? '家校通知' : 'Parents'}</span>
        </button>
      )}
      {isEnabled('macro_runner') && (
        <button
          id="btn-open-classroom-macros"
          onClick={onOpenMacroRunner}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-sky-50 text-sky-700 hover:bg-sky-100 border border-sky-200 transition-all cursor-pointer shadow-2xs text-xs font-semibold"
          title={lang === 'zh' ? '课堂宏动作编排中枢 (Classroom Action Macros)' : 'Action Macros'}
          aria-label={lang === 'zh' ? '课堂宏动作编排中枢 (Classroom Action Macros)' : 'Action Macros'}
        >
          <span aria-hidden="true">⚡</span>
          <span>{lang === 'zh' ? '宏动作' : 'Macros'}</span>
        </button>
      )}
      {isEnabled('hardware_bridge') && (
        <button
          id="btn-open-hardware-bridge"
          onClick={onOpenHardwareSettings}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300 transition-all cursor-pointer shadow-2xs text-xs font-semibold"
          title={lang === 'zh' ? '硬件教具生态标准化网关设置' : 'Hardware Bridge'}
          aria-label={lang === 'zh' ? '硬件教具生态标准化网关设置' : 'Hardware Bridge'}
        >
          <span aria-hidden="true">🎛️</span>
          <span>{lang === 'zh' ? '硬件网关' : 'Hardware'}</span>
        </button>
      )}
      <ExtensionPointRenderer
        slot="classroom.toolbar.quick_action"
        slotProps={{ lessonId: selectedLesson, lang }}
        excludeExtensionIds={pinnedPlugins}
      />
    </div>
  );
}
