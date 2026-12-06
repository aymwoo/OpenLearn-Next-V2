/**
 * IL0QZ8：一键更新失败时必须返回业务错误，而不是生产环境通用的 500。
 */
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { registerPluginsRoutes } from '../routes/plugins.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { HotReloadActivationError, PluginUpdateRollbackError } from '../../packages/core/plugin-host/errors.js';

vi.mock('../utils/url-safety.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/url-safety.js')>();
  return {
    ...actual,
    fetchWithSafeRedirects: vi.fn(async () => new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))),
  };
});

describe('one-click-update 失败语义', () => {
  let app: express.Express;
  let server: Server;
  let baseUrl: string;
  const adminId = 'usr-il0qz8-admin';
  const adminToken = 'tok-il0qz8-admin';

  beforeAll(async () => {
    const now = Date.now();
    kernelContainer.db
      .prepare(
        'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(adminId, 'il0qz8_admin', 'placeholder', 'administrator', 'IL0QZ8', now);
    kernelContainer.db
      .prepare('INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(
        adminToken,
        JSON.stringify({ userId: adminId, role: 'administrator', username: 'il0qz8_admin' }),
        now,
        now + 3600_000,
      );

    app = express();
    app.use(express.json());
    registerPluginsRoutes({ app, io: { emit: () => {} } } as never);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  it('PluginHost 域错误返回 400 + 业务错误码，不回 500 或内部细节', async () => {
    vi.spyOn(kernelContainer.pluginDistributionManager, 'updateFromZip').mockRejectedValueOnce(
      new HotReloadActivationError(
        'ext-il0qz8',
        '(hot-reload)',
        new Error('Failed to resolve module specifier from "data:text/javascript;base64,QUJDREVGRw=="'),
      ),
    );

    const res = await fetch(`${baseUrl}/api/plugins/ext-il0qz8/one-click-update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `edu_os_token=${adminToken}` },
      body: JSON.stringify({ downloadUrl: 'https://plugins.example.com/update.zip' }),
    });
    const body = (await res.json()) as { success?: boolean; code?: string; error?: string };

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.code).toBe('PLUGIN_UPDATE_FAILED');
    expect(body.error).not.toMatch(/Internal server error/);
    expect(body.error).not.toMatch(/data:text\/javascript/);
  });

  it('更新失败并回滚时透传 PLUGIN_UPDATE_ROLLED_BACK，前端可给出重装指引（IL0R0U）', async () => {
    vi.spyOn(kernelContainer.pluginDistributionManager, 'updateFromZip').mockRejectedValueOnce(
      new PluginUpdateRollbackError('ext-il0r0u', '1.0.0', '1.1.0', new Error('activation failed')),
    );

    const res = await fetch(`${baseUrl}/api/plugins/ext-il0r0u/one-click-update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `edu_os_token=${adminToken}` },
      body: JSON.stringify({ downloadUrl: 'https://plugins.example.com/update.zip' }),
    });
    const body = (await res.json()) as { success?: boolean; code?: string; error?: string };

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.code).toBe('PLUGIN_UPDATE_ROLLED_BACK');
    expect(body.error).not.toMatch(/data:text\/javascript/);
  });
});
