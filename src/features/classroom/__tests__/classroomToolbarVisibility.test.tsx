import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ClassroomToolbarControlPage } from '../ClassroomToolbarControlPage';
import {
  CLASSROOM_TOOLBAR_FEATURES,
  CLASSROOM_TOOLBAR_PINNABLE_FEATURES,
  isClassroomToolbarFeatureEnabled,
  isClassroomToolbarFeaturePrimary,
  resetClassroomToolbarVisibility,
  setClassroomToolbarPreset,
  getClassroomToolbarPreset,
} from '../classroomToolbarVisibility';

const STORAGE_KEY = 'openlearn:classroom-toolbar-visibility:v2';
const LEGACY_STORAGE_KEY = 'openlearn:classroom-toolbar-visibility:v1';

describe('classroom toolbar visibility', () => {
  beforeEach(() => {
    localStorage.clear();
    resetClassroomToolbarVisibility();
    setClassroomToolbarPreset('minimal');
  });

  afterEach(() => {
    cleanup();
    resetClassroomToolbarVisibility();
    localStorage.clear();
  });

  it('默认极简档：只常驻抽问与投票，其余入口可用但收纳', () => {
    expect(getClassroomToolbarPreset()).toBe('minimal');
    expect(isClassroomToolbarFeaturePrimary('roll_call')).toBe(true);
    expect(isClassroomToolbarFeaturePrimary('quick_poll')).toBe(true);
    for (const id of ['back_to_portal', 'session_manager', 'lesson_switch', 'student_window']) {
      expect(isClassroomToolbarFeaturePrimary(id)).toBe(false);
      expect(isClassroomToolbarFeatureEnabled(id)).toBe(true);
    }
  });

  it('每个功能都有「启用」开关，可置顶的功能额外有「常驻」开关', () => {
    render(<ClassroomToolbarControlPage lang="zh" />);

    for (const feature of CLASSROOM_TOOLBAR_FEATURES) {
      expect(screen.getByTestId(`classroom-toolbar-enabled-${feature.id}`)).toBeTruthy();
    }
    expect(screen.getAllByTestId(/^classroom-toolbar-primary-/)).toHaveLength(
      CLASSROOM_TOOLBAR_PINNABLE_FEATURES.length,
    );
    for (const feature of CLASSROOM_TOOLBAR_FEATURES) {
      const enabled = screen.getByTestId(`classroom-toolbar-enabled-${feature.id}`);
      expect(enabled.getAttribute('aria-checked')).toBe('true');
    }
  });

  it('关闭功能后写入 v2 键并转为自定义档，全部恢复显示后回到专业档', () => {
    render(<ClassroomToolbarControlPage lang="zh" />);

    fireEvent.click(screen.getByTestId('classroom-toolbar-enabled-quick_poll'));
    expect(isClassroomToolbarFeatureEnabled('quick_poll')).toBe(false);
    expect(getClassroomToolbarPreset()).toBe('custom');
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    expect(stored.preset).toBe('custom');
    expect(stored.disabled).toContain('quick_poll');

    fireEvent.click(screen.getByRole('button', { name: '全部恢复显示' }));
    expect(isClassroomToolbarFeatureEnabled('quick_poll')).toBe(true);
    expect(getClassroomToolbarPreset()).toBe('pro');
  });

  it('三档预设一键切换，常驻集合随之变化', () => {
    render(<ClassroomToolbarControlPage lang="zh" />);

    fireEvent.click(screen.getByTestId('classroom-toolbar-preset-standard'));
    expect(getClassroomToolbarPreset()).toBe('standard');
    expect(isClassroomToolbarFeaturePrimary('lesson_switch')).toBe(true);
    expect(isClassroomToolbarFeaturePrimary('student_window')).toBe(true);
    expect(isClassroomToolbarFeaturePrimary('back_to_portal')).toBe(false);

    fireEvent.click(screen.getByTestId('classroom-toolbar-preset-minimal'));
    expect(isClassroomToolbarFeaturePrimary('lesson_switch')).toBe(false);
  });

  it('手动置顶后转为自定义档，「恢复当前预设默认」回退到档位默认', () => {
    render(<ClassroomToolbarControlPage lang="zh" />);

    fireEvent.click(screen.getByTestId('classroom-toolbar-primary-session_manager'));
    expect(getClassroomToolbarPreset()).toBe('custom');
    expect(isClassroomToolbarFeaturePrimary('session_manager')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '恢复当前预设默认' }));
    expect(isClassroomToolbarFeaturePrimary('session_manager')).toBe(false);
  });

  it('v1 键中有手工关闭项时迁移为自定义档并保留勾选', async () => {
    vi.resetModules();
    localStorage.clear();
    localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ quick_poll: false }));
    const mod = await import('../classroomToolbarVisibility');
    expect(mod.getClassroomToolbarPreset()).toBe('custom');
    expect(mod.isClassroomToolbarFeatureEnabled('quick_poll')).toBe(false);
    expect(mod.isClassroomToolbarFeaturePrimary('back_to_portal')).toBe(true);
  });

  it('v1 全开（未手工改过）迁移到极简默认', async () => {
    vi.resetModules();
    localStorage.clear();
    localStorage.setItem(
      LEGACY_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(CLASSROOM_TOOLBAR_FEATURES.map((feature) => [feature.id, true]))),
    );
    const mod = await import('../classroomToolbarVisibility');
    expect(mod.getClassroomToolbarPreset()).toBe('minimal');
    expect(mod.isClassroomToolbarFeaturePrimary('lesson_switch')).toBe(false);
  });
});
