import { useCallback, useSyncExternalStore } from 'react';

/**
 * 课堂工具开关表 + 界面预设（Issue IL67I4）。
 *
 * 两层语义，不要混：
 * - **启用（enabled）**：关掉后该功能在顶栏与「课堂工具」面板里都不再渲染（沿用旧行为）。
 * - **常驻（primary）**：仅在顶栏直接渲染，还是不常驻、只出现在「课堂工具」面板里。
 *
 * 三档预设决定常驻集合：极简（默认，首屏只留核心操作）/ 标准 / 专业（接近现状）。
 * 教师单项微调后档位自动转为「自定义」，`恢复当前预设默认` 可一键回到档位默认值。
 * 持久化键升级到 v2，读到 v1 时按旧勾选自动迁移（有手工关闭过的记为自定义档）。
 */
export type ClassroomToolbarGroupId = 'stage' | 'interaction' | 'quick_action' | 'manage';
export type ClassroomToolbarPresetId = 'minimal' | 'standard' | 'pro' | 'custom';

export interface ClassroomToolbarFeature {
  id: string;
  group: ClassroomToolbarGroupId;
  zh: string;
  en: string;
  /** 是否允许教师设置「常驻顶栏」。只有顶栏直出的入口才是可置顶的。 */
  canPin?: boolean;
}

export const CLASSROOM_TOOLBAR_GROUPS: { id: ClassroomToolbarGroupId; zh: string; en: string }[] = [
  { id: 'stage', zh: '阶段流程', en: 'Stage Flow' },
  { id: 'interaction', zh: '课堂互动', en: 'Interaction' },
  { id: 'quick_action', zh: '快捷工具', en: 'Quick Actions' },
  { id: 'manage', zh: '课堂管理', en: 'Classroom Management' },
];

export const CLASSROOM_TOOLBAR_FEATURES: ClassroomToolbarFeature[] = [
  { id: 'stage_stepper', group: 'stage', zh: '阶段导航（课前/课中/结课/简报）', en: 'Stage Stepper' },
  { id: 'quick_poll', group: 'interaction', zh: '极速投票', en: 'Quick Poll', canPin: true },
  { id: 'activity_run', group: 'interaction', zh: '发起学案活动', en: 'Lesson Activity Run' },
  { id: 'buzzer', group: 'interaction', zh: '发起抢答', en: 'Buzzer' },
  { id: 'exit_ticket', group: 'interaction', zh: '60s 通票', en: 'Exit Ticket' },
  { id: 'stage_display', group: 'interaction', zh: '打开大屏展台', en: 'Stage Display' },
  { id: 'roll_call', group: 'interaction', zh: '随机抽问', en: 'Roll Call', canPin: true },
  { id: 'leaderboard', group: 'interaction', zh: '积分榜', en: 'Leaderboard' },
  { id: 'pacing_barometer', group: 'interaction', zh: '节奏晴雨表', en: 'Pacing Barometer' },
  { id: 'diagnostic_center', group: 'quick_action', zh: '课堂异常告警中心', en: 'Diagnostic Center' },
  { id: 'mastery_prediction', group: 'quick_action', zh: 'AI 实时学情预测', en: 'AI Mastery Prediction' },
  { id: 'group_collab', group: 'quick_action', zh: '小组协作与画廊互评', en: 'Group Collab' },
  { id: 'showcase_diff', group: 'quick_action', zh: '多屏对比投屏', en: 'Multi-Screen Diff' },
  { id: 'peer_review', group: 'quick_action', zh: '作业互评与赏析秀场', en: 'Peer Review' },
  { id: 'parent_notification', group: 'quick_action', zh: '家校通知生成器', en: 'Parent Notification' },
  { id: 'macro_runner', group: 'quick_action', zh: '课堂宏动作编排', en: 'Action Macros' },
  { id: 'hardware_bridge', group: 'quick_action', zh: '硬件教具网关', en: 'Hardware Bridge' },
  { id: 'in_context_drawer', group: 'quick_action', zh: '课中设置抽屉', en: 'In-Class Settings', canPin: true },
  { id: 'back_to_portal', group: 'manage', zh: '返回门户', en: 'Back to Portal', canPin: true },
  { id: 'session_manager', group: 'manage', zh: '会话档案', en: 'Sessions', canPin: true },
  { id: 'lesson_switch', group: 'manage', zh: '课节切换与编辑', en: 'Lesson Switch', canPin: true },
  { id: 'student_window', group: 'manage', zh: '学生视角预览（独立 Tab）', en: 'Student Preview', canPin: true },
  {
    id: 'student_presentation',
    group: 'manage',
    zh: '学生演示（指定学生上台）',
    en: 'Student Presentation',
    canPin: true,
  },
];

export const CLASSROOM_TOOLBAR_PINNABLE_FEATURES = CLASSROOM_TOOLBAR_FEATURES.filter((feature) => feature.canPin);

export const CLASSROOM_TOOLBAR_PRESETS: {
  id: Exclude<ClassroomToolbarPresetId, 'custom'>;
  zh: string;
  en: string;
  descriptionZh: string;
  descriptionEn: string;
}[] = [
  {
    id: 'minimal',
    zh: '极简',
    en: 'Minimal',
    descriptionZh: '首屏只留抽问、投票、锁定与两个入口，其余收进「课堂工具」。',
    descriptionEn: 'Keep roll call, poll, lock and two entries; everything else folds into Class tools.',
  },
  {
    id: 'standard',
    zh: '标准',
    en: 'Standard',
    descriptionZh: '在极简基础上常驻会话、课节切换、学生预览与演示。',
    descriptionEn: 'Adds sessions, lesson switch, student preview and presentation.',
  },
  {
    id: 'pro',
    zh: '专业',
    en: 'Pro',
    descriptionZh: '接近现状，所有顶栏入口平铺。',
    descriptionEn: 'Closest to the previous layout with every toolbar entry visible.',
  },
];

const PRESET_PRIMARY: Record<Exclude<ClassroomToolbarPresetId, 'custom'>, string[]> = {
  // 极简：只把抽问与投票提到顶栏，其余入口收进「课堂工具」。
  minimal: ['roll_call', 'quick_poll'],
  // 标准：在极简基础上常驻课节切换、会话、学生预览与演示。
  standard: [
    'roll_call',
    'quick_poll',
    'in_context_drawer',
    'session_manager',
    'lesson_switch',
    'student_window',
    'student_presentation',
  ],
  // 专业：沿用改造前的顶栏布局（抽问/投票仍在「课堂工具」面板里）。
  pro: [
    'back_to_portal',
    'in_context_drawer',
    'session_manager',
    'lesson_switch',
    'student_window',
    'student_presentation',
  ],
};

const STORAGE_KEY = 'openlearn:classroom-toolbar-visibility:v2';
const LEGACY_STORAGE_KEY = 'openlearn:classroom-toolbar-visibility:v1';

export type ClassroomToolbarVisibility = Record<string, boolean>;

export interface ClassroomToolbarState {
  preset: ClassroomToolbarPresetId;
  /** 被教师显式关闭的功能 id（关闭后不再出现在任何入口）。 */
  disabled: string[];
  /** 常驻顶栏的功能 id；仅 custom 档读取，其余档由预设推导。 */
  primary: string[];
  /** 被教师置顶到顶栏的插件工具（`pluginId/extensionId`）。 */
  pinnedPlugins: string[];
}

const FEATURE_IDS = CLASSROOM_TOOLBAR_FEATURES.map((feature) => feature.id);
const FEATURE_ID_SET = new Set(FEATURE_IDS);

function defaultState(): ClassroomToolbarState {
  return { preset: 'minimal', disabled: [], primary: [], pinnedPlugins: [] };
}

function sanitizeIdList(value: unknown, allowed: (id: string) => boolean): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !allowed(item) || seen.has(item)) continue;
    seen.add(item);
  }
  return [...seen];
}

/** v1：`{ [featureId]: boolean }` 全量开关表。 */
function migrateFromV1(raw: unknown): ClassroomToolbarState | null {
  if (!raw || typeof raw !== 'object') return null;
  const disabled: string[] = [];
  let touched = false;
  for (const id of FEATURE_IDS) {
    const value = (raw as Record<string, unknown>)[id];
    if (value === false) {
      disabled.push(id);
      touched = true;
    }
  }
  // 旧版本默认是全部显示；没有任何手工关闭的用户直接落到新版默认（极简）。
  if (!touched) return defaultState();
  return {
    preset: 'custom',
    disabled,
    primary: PRESET_PRIMARY.pro.filter((id) => !disabled.includes(id)),
    pinnedPlugins: [],
  };
}

function loadState(): ClassroomToolbarState {
  const defaults = defaultState();
  if (typeof localStorage === 'undefined') return defaults;
  try {
    const rawV2 = localStorage.getItem(STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (!parsed || typeof parsed !== 'object') return defaults;
      const preset = (parsed as { preset?: unknown }).preset;
      return {
        preset:
          preset === 'minimal' || preset === 'standard' || preset === 'pro' || preset === 'custom' ? preset : 'minimal',
        disabled: sanitizeIdList((parsed as { disabled?: unknown }).disabled, (id) => FEATURE_ID_SET.has(id)),
        primary: sanitizeIdList((parsed as { primary?: unknown }).primary, (id) => FEATURE_ID_SET.has(id)),
        pinnedPlugins: sanitizeIdList(
          (parsed as { pinnedPlugins?: unknown }).pinnedPlugins,
          (id) => id.includes('/') && id.length <= 200,
        ),
      };
    }
    const rawV1 = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (rawV1) {
      const migrated = migrateFromV1(JSON.parse(rawV1));
      if (migrated) return migrated;
    }
  } catch {
    // 存储损坏时退回默认档位，不阻断上课。
  }
  return defaults;
}

let state: ClassroomToolbarState = loadState();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function persist() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 隐私模式/配额不足：只影响刷新后的记忆，不影响本次上课。
  }
}

function commit(next: ClassroomToolbarState) {
  state = next;
  persist();
  emit();
}

function presetPrimary(preset: ClassroomToolbarPresetId): string[] {
  if (preset === 'custom') return state.primary;
  return PRESET_PRIMARY[preset];
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ClassroomToolbarState {
  return state;
}

export function isClassroomToolbarFeatureEnabled(id: string): boolean {
  return !state.disabled.includes(id);
}

export function isClassroomToolbarFeaturePrimary(id: string): boolean {
  if (state.disabled.includes(id)) return false;
  return presetPrimary(state.preset).includes(id);
}

export function getClassroomToolbarPreset(): ClassroomToolbarPresetId {
  return state.preset;
}

export function getPinnedPluginTools(): string[] {
  return state.pinnedPlugins;
}

export function setClassroomToolbarFeatureEnabled(id: string, enabled: boolean) {
  if (!FEATURE_ID_SET.has(id)) return;
  const disabled = enabled ? state.disabled.filter((item) => item !== id) : [...new Set([...state.disabled, id])];
  commit({
    ...state,
    // 手工改动即偏离预设：切到自定义，并把当前生效的常驻集合固化下来。
    preset: 'custom',
    primary: [...presetPrimary(state.preset)],
    disabled,
  });
}

export function setClassroomToolbarFeaturePrimary(id: string, primary: boolean) {
  if (!FEATURE_ID_SET.has(id) || !CLASSROOM_TOOLBAR_PINNABLE_FEATURES.some((item) => item.id === id)) return;
  const current = presetPrimary(state.preset);
  const next = primary ? [...new Set([...current, id])] : current.filter((item) => item !== id);
  commit({ ...state, preset: 'custom', primary: next });
}

export function setClassroomToolbarPreset(preset: ClassroomToolbarPresetId) {
  if (preset === 'custom') return;
  commit({ ...state, preset, primary: [...PRESET_PRIMARY[preset]], disabled: [] });
}

/** 恢复当前预设的默认勾选（保留插件置顶）。 */
export function resetClassroomToolbarPreset() {
  const preset = state.preset === 'custom' ? 'minimal' : state.preset;
  commit({ ...state, preset, primary: [...PRESET_PRIMARY[preset]], disabled: [] });
}

/** 一键全部显示（专业档语义，兼容旧「全部恢复显示」入口）。 */
export function resetClassroomToolbarVisibility() {
  commit({ ...state, preset: 'pro', primary: [...PRESET_PRIMARY.pro], disabled: [] });
}

export function setPluginToolPinned(key: string, pinned: boolean) {
  if (typeof key !== 'string' || !key.includes('/')) return;
  const rest = state.pinnedPlugins.filter((item) => item !== key);
  commit({ ...state, pinnedPlugins: pinned ? [...rest, key] : rest });
}

export function useClassroomToolbarVisibility() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const isEnabled = useCallback((id: string) => !snapshot.disabled.includes(id), [snapshot]);
  const isPrimary = useCallback(
    (id: string) => !snapshot.disabled.includes(id) && presetPrimary(snapshot.preset).includes(id),
    [snapshot],
  );
  return {
    preset: snapshot.preset,
    disabled: snapshot.disabled,
    primary: snapshot.primary,
    pinnedPlugins: snapshot.pinnedPlugins,
    isEnabled,
    isPrimary,
    setFeatureEnabled: setClassroomToolbarFeatureEnabled,
    setFeaturePrimary: setClassroomToolbarFeaturePrimary,
    setPreset: setClassroomToolbarPreset,
    resetPreset: resetClassroomToolbarPreset,
    resetAll: resetClassroomToolbarVisibility,
    setPluginPinned: setPluginToolPinned,
  };
}
