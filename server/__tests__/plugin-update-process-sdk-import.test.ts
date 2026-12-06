/**
 * IL0QZ8 回归：社区插件（process 模式 + 导入 @openlearn/plugin-sdk）一键更新。
 *
 * 修复前 `reloadPlugin()` 在进入 worker/process 分支之前先用 `data:` URL
 * 执行新 bundle 以提取 manifest；bundle 里被 external 的 SDK 裸导入无法从
 * data URL 解析，更新链路抛 HotReloadActivationError，路由返回 500。
 *
 * 这里用真实 kernelContainer 跑完整安装 → 激活 → 更新，确保更新成功且新版本
 * 仍处 ACTIVE。不依赖外部网络：插件包由 JSZip 在测试内生成。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { PluginState } from '../../packages/core/plugin-host/types.js';

const MANIFEST_ID = 'ext-il0qz8-sdk-importer';

async function buildPluginZip(workDir: string, version: string): Promise<string> {
  const manifest = {
    id: MANIFEST_ID,
    name: 'SDK Importing Plugin',
    version,
    main: 'index.js',
    executionMode: 'process',
    description: 'repro for IL0QZ8',
  };
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file(
    'index.js',
    [
      "import { IDatabaseToken } from '@openlearn/plugin-sdk';",
      `export const manifest = ${JSON.stringify(manifest)};`,
      'export async function activate() { if (!IDatabaseToken) throw new Error("sdk token missing"); }',
      'export async function deactivate() {}',
    ].join('\n'),
  );
  const zipPath = path.join(workDir, `${MANIFEST_ID}-${version}.zip`);
  fs.writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
  return zipPath;
}

describe('IL0QZ8 · 社区插件一键热更新（process + SDK import）', () => {
  let workDir: string;
  let pluginId: string | undefined;

  beforeAll(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'il0qz8-update-'));
  });

  afterAll(async () => {
    if (pluginId) {
      try {
        await kernelContainer.pluginHost.uninstallPlugin(pluginId);
      } catch {
        /* 测试失败时插件可能处于中间态，清理尽力而为 */
      }
    }
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('更新后保留原插件 UUID、版本递增且仍为 ACTIVE', async () => {
    const v1 = await buildPluginZip(workDir, '1.0.0');
    const v2 = await buildPluginZip(workDir, '1.1.0');

    const installed = await kernelContainer.pluginHost.installPluginFromZip(v1, undefined, {
      communityOfficial: true,
    });
    pluginId = installed.pluginId as string;
    await kernelContainer.pluginHost.activatePlugin(pluginId);
    expect(kernelContainer.pluginHost.getPluginState(pluginId)).toBe(PluginState.ACTIVE);

    const result = await kernelContainer.pluginDistributionManager.updateFromZip(v2, {
      targetPluginId: pluginId,
      allowDowngrade: false,
      communityOfficial: true,
    });

    expect(result.pluginId).toBe(pluginId);
    expect(result.oldVersion).toBe('1.0.0');
    expect(result.newVersion).toBe('1.1.0');
    expect(result.snapshotId).toBeTruthy();
    expect(kernelContainer.pluginHost.getPluginState(pluginId)).toBe(PluginState.ACTIVE);
    expect(kernelContainer.pluginHost.getPluginManifest(pluginId)?.id).toBe(MANIFEST_ID);
  }, 120_000);
});
