/**
 * @vitest-environment node
 *
 * Issue IL0WSX：四处强制守卫（contributions / execute-command /
 * sandbox-command / 插件 API 网关）必须按会话身份拦截个人已停用的插件。
 * 同时钉住两条「不能误伤」：管理员批准的 public 路由、内核命令不受影响。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerPluginsRoutes } from '../routes/plugins.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { setUserPluginScope } from '../../packages/core/plugin-host/user-scope.js';
import { approveDeclaredPublicRoutes } from '../../packages/core/plugin-host/public-routes.js';
import { checkPluginEffectiveForRequester, resolveOwningPluginId } from '../services/plugin-user-scope.js';
import { buildOpenAITools } from '../ai-agent.js';

const PREFIX = 'il0wsx_enf_';
const teacher = `${PREFIX}teacher`;
const admin = `${PREFIX}admin`;
const pluginUuid = `${PREFIX}uuid`;
const manifestId = `${PREFIX}ext`;
const cmdType = `${manifestId}.ping`;
const token = `${PREFIX}tok`;
const tokenAdmin = `${PREFIX}tok_admin`;
const cookie = (t: string) => ({ Cookie: `edu_os_token=${t}` });

describe('插件个人作用域：服务端四处强制守卫（Issue IL0WSX）', () => {
  let server: Server;
  let baseUrl: string;
  const db = kernelContainer.db;
  const bus = kernelContainer.commandBus;

  beforeAll(async () => {
    const now = Date.now();
    const insertUser = db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertUser.run(teacher, `${PREFIX}t`, 'x', 'teacher', 'T', now);
    insertUser.run(admin, `${PREFIX}a`, 'x', 'administrator', 'A', now);
    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    const exp = now + 60 * 60 * 1000;
    insertSession.run(token, JSON.stringify({ userId: teacher, role: 'teacher', username: `${PREFIX}t` }), now, exp);
    insertSession.run(
      tokenAdmin,
      JSON.stringify({ userId: admin, role: 'administrator', username: `${PREFIX}a` }),
      now,
      exp,
    );

    const manifest = {
      id: manifestId,
      name: 'Enforce Test Plugin',
      api: { routes: [{ method: 'GET', path: '/ping', auth: false }] },
    };
    db.prepare(
      `INSERT OR REPLACE INTO plugins
        (id, name, manifest, source_code, status, created_at, loader_version)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(pluginUuid, manifest.name, JSON.stringify(manifest), '', 'active', now, 'esm');
    approveDeclaredPublicRoutes(db, [pluginUuid, manifestId], manifest);
    setUserPluginScope(db, pluginUuid, teacher, false, now);

    kernelContainer.actionRegistry.register({
      id: `${PREFIX}action`,
      commandType: cmdType,
      description: 'test-only plugin ping',
      capabilityRequired: 'plugin:read',
      inputSchema: { type: 'OBJECT', properties: {} },
    });
    bus.registerHandler(cmdType, {
      async execute() {
        return { pong: true };
      },
    });

    const app = express();
    app.use(express.json());
    registerPluginsRoutes({ app, io: { emit: () => {} } } as unknown as Parameters<typeof registerPluginsRoutes>[0]);
    await new Promise<void>((resolve) => {
      server = createServer(app).listen(0, '127.0.0.1', () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bus.unregisterHandler(cmdType);
    kernelContainer.actionRegistry.unregister(`${PREFIX}action`);
    db.prepare('DELETE FROM plugin_user_scopes WHERE plugin_id = ?').run(pluginUuid);
    db.prepare('DELETE FROM plugin_public_routes WHERE plugin_key IN (?, ?)').run(pluginUuid, manifestId);
    db.prepare('DELETE FROM plugins WHERE id = ?').run(pluginUuid);
    for (const t of [token, tokenAdmin]) db.prepare('DELETE FROM client_sessions WHERE id = ?').run(t);
    for (const id of [teacher, admin]) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  });

  it('D5：plugin.set_user_scope 已登记，但不暴露给 AI Agent 工具箱', () => {
    const descriptor = kernelContainer.actionRegistry.getActionByCommandType('plugin.set_user_scope');
    expect(descriptor).toMatchObject({
      exposeToAgent: false,
      isHighRisk: false,
      capabilityRequired: 'plugin:self_scope',
    });
    const toolNames = buildOpenAITools('teacher').map((t: { function: { name: string } }) => t.function.name);
    expect(toolNames).not.toContain('plugin_set_user_scope');
  });

  it('命令归属解析：插件命名空间返回 DB UUID，内核命令不归属', () => {
    expect(resolveOwningPluginId(cmdType)).toBe(pluginUuid);
    expect(resolveOwningPluginId('plugin.set_user_scope')).toBeUndefined();
    expect(resolveOwningPluginId('lesson.create')).toBeUndefined();
  });

  it('contributions：个人停用 → 空数组；管理员仍拿到贡献', async () => {
    const denied = await fetch(`${baseUrl}/api/plugins/${manifestId}/contributions`, { headers: cookie(token) });
    expect(denied.status).toBe(200);
    await expect(denied.json()).resolves.toEqual({ success: true, result: [] });

    const allowed = await fetch(`${baseUrl}/api/plugins/${manifestId}/contributions`, {
      headers: cookie(tokenAdmin),
    });
    expect(allowed.status).toBe(200);
    const body = await allowed.json();
    expect(Array.isArray(body.result)).toBe(true);
  });

  it('execute-command：命中个人停用插件的命令 → 403 PLUGIN_NOT_ENABLED_FOR_USER', async () => {
    const res = await fetch(`${baseUrl}/api/plugins/execute-command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...cookie(token) },
      body: JSON.stringify({ type: cmdType, payload: {} }),
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      success: false,
      code: 'PLUGIN_NOT_ENABLED_FOR_USER',
    });
  });

  it('内核命令不受个人作用域影响（无法归属 → 保持现状）', () => {
    const requester = { isAdmin: false, isTeacher: true, userId: teacher };
    // 内核命令解析不到插件归属，因此调用方不会施加个人作用域守卫。
    expect(resolveOwningPluginId('plugin.set_user_scope')).toBeUndefined();
    expect(checkPluginEffectiveForRequester(requester, pluginUuid)).toMatchObject({
      status: 403,
      code: 'PLUGIN_NOT_ENABLED_FOR_USER',
    });
  });

  it('sandbox-command：同样 403', async () => {
    const res = await fetch(`${baseUrl}/api/plugins/${manifestId}/sandbox-command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...cookie(token) },
      body: JSON.stringify({ type: 'ping', payload: {} }),
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: 'PLUGIN_NOT_ENABLED_FOR_USER' });
  });

  it('插件 API 网关：已批准 public 路由不受个人开关影响；登录路由被拦截', async () => {
    // 匿名 approved public 路由：不应返回我们的 403 作用域错误（后续派发失败与否不在本测试范围）。
    const publicRes = await fetch(`${baseUrl}/api/plugins/${manifestId}/ping`);
    const publicBody = await publicRes.json().catch(() => ({}));
    expect(publicBody?.code).not.toBe('PLUGIN_NOT_ENABLED_FOR_USER');

    // 教师已个人停用：即使路由是公开声明，带会话访问也必须被作用域守卫拦下。
    const authed = await fetch(`${baseUrl}/api/plugins/${manifestId}/ping`, { headers: cookie(token) });
    expect(authed.status).toBe(403);
    await expect(authed.json()).resolves.toMatchObject({ code: 'PLUGIN_NOT_ENABLED_FOR_USER' });
  });

  it('重新启用后命令恢复可用', async () => {
    setUserPluginScope(db, pluginUuid, teacher, true, Date.now());
    try {
      const res = await fetch(`${baseUrl}/api/plugins/execute-command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...cookie(token) },
        body: JSON.stringify({ type: cmdType, payload: {} }),
      });
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({ success: true, result: { pong: true } });
    } finally {
      setUserPluginScope(db, pluginUuid, teacher, false, Date.now());
    }
  });
});
