import React, { useMemo } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  CLASSROOM_TOOLBAR_FEATURES,
  CLASSROOM_TOOLBAR_GROUPS,
  CLASSROOM_TOOLBAR_PRESETS,
  CLASSROOM_TOOLBAR_PINNABLE_FEATURES,
  useClassroomToolbarVisibility,
} from './classroomToolbarVisibility';
import { useOptionalPluginHost } from '../../plugin-host/plugin-host-context';
import { usePluginHostStore } from '../../plugin-host/plugin-host-store';

/** 课堂顶部可能承载插件工具的两个槽位：置顶后由顶栏常驻区渲染。 */
const PINNABLE_PLUGIN_SLOTS = ['classroom.toolbar.quick_action', 'classroom.tool'] as const;

/**
 * 课堂工具开关列表（控制页与开课前设置弹窗共用）。
 *
 * 三档预设一键套用；每一项可以单独控制「启用」与「常驻顶栏」，
 * 手动改动后档位转为「自定义」，并可用「恢复当前预设默认」一键回退。
 */
export function ClassroomToolbarFeatureSettings({ lang = 'zh' }: { lang?: 'zh' | 'en' }) {
  const {
    preset,
    isEnabled,
    isPrimary,
    setFeatureEnabled,
    setFeaturePrimary,
    setPreset,
    resetPreset,
    pinnedPlugins,
    setPluginPinned,
  } = useClassroomToolbarVisibility();
  const zh = lang === 'zh';
  const host = useOptionalPluginHost();
  // 插件激活是异步的：订阅激活列表变化，才能把新装插件的工具补进置顶清单。
  const activePlugins = usePluginHostStore((s) => s.activePlugins);

  const pluginTools = useMemo(() => {
    if (!host) return [] as { key: string; label: string; slot: string }[];
    const activeIds = new Set(activePlugins.map((plugin) => plugin.id));
    const seen = new Set<string>();
    const rows: { key: string; label: string; slot: string }[] = [];
    for (const slot of PINNABLE_PLUGIN_SLOTS) {
      const extensions = host.getExtensions(slot as never) || [];
      for (const ext of extensions) {
        if (!activeIds.has(ext.pluginId)) continue;
        const key = `${ext.pluginId}/${ext.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ key, label: ext.label || ext.id, slot });
      }
    }
    return rows;
  }, [host, activePlugins]);

  const presetLabel = (id: string) => {
    const found = CLASSROOM_TOOLBAR_PRESETS.find((item) => item.id === id);
    if (found) return zh ? found.zh : found.en;
    return zh ? '自定义' : 'Custom';
  };

  const renderSwitch = (checked: boolean, onChange: (next: boolean) => void, label: string, testId: string) => (
    <span className="relative inline-flex h-5 w-9 shrink-0 items-center">
      {/* 原生 checkbox + role="switch"：键盘、焦点与读屏语义都由浏览器保证，
          不依赖仅 Safari 支持的 switch 属性。 */}
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
        data-testid={testId}
      />
      <span
        aria-hidden="true"
        className="h-5 w-9 rounded-full bg-slate-300 transition-colors peer-checked:bg-primary-solid peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-theme dark:bg-slate-600"
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-4' : ''
        }`}
      />
    </span>
  );

  return (
    <div className="flex flex-col gap-4">
      {/* 三档预设：批量套用常驻清单 */}
      <section className="flex flex-col gap-2" aria-label={zh ? '界面预设' : 'Interface preset'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-extrabold tracking-wide uppercase text-muted">
            {zh ? '界面预设' : 'Interface preset'}
          </h4>
          <span className="text-xs font-semibold text-main" data-testid="classroom-toolbar-current-preset">
            {zh ? '当前：' : 'Current: '}
            {presetLabel(preset)}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={zh ? '选择界面预设' : 'Select preset'}>
          {CLASSROOM_TOOLBAR_PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={preset === item.id}
              data-testid={`classroom-toolbar-preset-${item.id}`}
              onClick={() => setPreset(item.id)}
              title={zh ? item.descriptionZh : item.descriptionEn}
              className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                preset === item.id
                  ? 'border-primary-theme bg-primary-theme-light text-primary-ink'
                  : 'border-theme bg-surface text-main hover:bg-surface-secondary'
              }`}
            >
              {zh ? item.zh : item.en}
            </button>
          ))}
          <button
            type="button"
            onClick={resetPreset}
            className="inline-flex items-center gap-1 rounded-lg border border-theme bg-surface px-3 py-1.5 text-xs font-bold text-main hover:bg-surface-secondary transition-colors cursor-pointer"
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{zh ? '恢复当前预设默认' : 'Restore preset defaults'}</span>
          </button>
        </div>
        <p className="text-xs text-muted leading-relaxed">
          {zh
            ? '「常驻」决定入口是否直接出现在顶栏；关闭「启用」则该功能在顶栏与课堂工具面板里都不再出现。'
            : 'Primary controls whether an entry sits directly in the top bar; disabling removes it from both the top bar and the tools panel.'}
        </p>
      </section>

      {CLASSROOM_TOOLBAR_GROUPS.map((group) => {
        const features = CLASSROOM_TOOLBAR_FEATURES.filter((feature) => feature.group === group.id);
        if (features.length === 0) return null;
        return (
          <section key={group.id} className="flex flex-col gap-1.5">
            <h4 className="text-xs font-extrabold tracking-wide uppercase text-muted">{zh ? group.zh : group.en}</h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
              {features.map((feature) => {
                const label = zh ? feature.zh : feature.en;
                const enabled = isEnabled(feature.id);
                const primary = isPrimary(feature.id);
                const canPin = CLASSROOM_TOOLBAR_PINNABLE_FEATURES.some((item) => item.id === feature.id);
                return (
                  <div
                    key={feature.id}
                    data-testid={`classroom-toolbar-feature-${feature.id}`}
                    className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-theme bg-surface-secondary/40"
                  >
                    <span className="text-xs font-medium text-main truncate">{label}</span>
                    <span className="flex items-center gap-2 shrink-0">
                      {canPin ? (
                        <label className="flex items-center gap-1.5">
                          <span className="text-xs text-muted">{zh ? '常驻' : 'Pin'}</span>
                          {renderSwitch(
                            primary,
                            (next) => setFeaturePrimary(feature.id, next),
                            `${label} ${zh ? '常驻顶栏' : 'pinned to top bar'}`,
                            `classroom-toolbar-primary-${feature.id}`,
                          )}
                        </label>
                      ) : null}
                      <label className="flex items-center gap-1.5">
                        <span className="text-xs text-muted">{zh ? '启用' : 'On'}</span>
                        {renderSwitch(
                          enabled,
                          (next) => setFeatureEnabled(feature.id, next),
                          label,
                          `classroom-toolbar-enabled-${feature.id}`,
                        )}
                      </label>
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {pluginTools.length > 0 ? (
        <section className="flex flex-col gap-1.5" data-testid="classroom-toolbar-plugin-tools">
          <h4 className="text-xs font-extrabold tracking-wide uppercase text-muted">
            {zh ? '插件工具' : 'Plugin tools'}
          </h4>
          <p className="text-xs text-muted leading-relaxed">
            {zh
              ? '插件工具默认收在「课堂工具 → 快捷工具」里；置顶后才会出现在顶栏常驻区。'
              : 'Plugin tools live under Class tools → Quick actions by default; pin one to surface it in the top bar.'}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
            {pluginTools.map((tool) => {
              const pinned = pinnedPlugins.includes(tool.key);
              return (
                <label
                  key={tool.key}
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-theme bg-surface-secondary/40 cursor-pointer"
                >
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-main truncate">{tool.label}</span>
                    <span className="block text-2xs text-muted truncate">{tool.key}</span>
                  </span>
                  {renderSwitch(
                    pinned,
                    (next) => setPluginPinned(tool.key, next),
                    `${tool.label} ${zh ? '置顶到顶栏' : 'pinned to top bar'}`,
                    `classroom-plugin-pin-${tool.key.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
                  )}
                </label>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
