/**
 * @vitest-environment node
 *
 * Issue IL0WSX：教师个人插件开关端点的行为边界。
 * - 教师 A 停用 → 教师 B / 管理员不受影响；
 * - 学生访问端点 → 403；
 * - 全局停用时个人 enabled=true 仍不生效；
 * - body 伪造 userId 被忽略（只写自己那一份）；
 * - 缺偏好行时行为与现状一致。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerPluginsRoutes } from '../routes/plugins.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { getUserPluginScope } from '../../packages/core/plugin-host/user-scope.js';

const PREFIX = 'il0wsx_scope_';
const teacherA = `${PREFIX}teacher_a`;
const teacherB = `${PREFIX}teacher_b`;
const admin = `${PREFIX}admin`;
const student = `${PREFIX}student`;
const pluginUuid = `${PREFIX}plug_uuid`;
const manifestId = `${PREFIX}ext`;
const tokenA = `${PREFIX}tok_a`;
const tokenB = `${PREFIX}tok_b`;
const tokenAdmin = `${PREFIX}tok_admin`;
const tokenStudent = `${PREFIX}tok_stu`;

const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });

type ScopeRow = {
  id: string;
  status?: string;
  globalStatus?: string;
  userEnabled?: boolean | null;
  effective?: boolean;
  manifestId?: string;
};

describe('插件个人作用域端点（Issue IL0WSX）', () => {
  let server: Server;
  let baseUrl: string;
  const db = kernelContainer.db;

  const putScope = (token: string, body: unknown) =>
    fetch(`${baseUrl}/api/plugins/${encodeURIComponent(manifestId)}/my-scope`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...cookie(token) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    const now = Date.now();
    const insertUser = db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertUser.run(teacherA, `${PREFIX}ta`, 'x', 'teacher', 'TA', now);
    insertUser.run(teacherB, `${PREFIX}tb`, 'x', 'teacher', 'TB', now);
    insertUser.run(admin, `${PREFIX}admin`, 'x', 'administrator', 'Admin', now);
    insertUser.run(student, `${PREFIX}stu`, 'x', 'student', 'Stu', now);

    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    const exp = now + 60 * 60 * 1000;
    insertSession.run(tokenA, JSON.stringify({ userId: teacherA, role: 'teacher', username: `${PREFIX}ta` }), now, exp);
    insertSession.run(tokenB, JSON.stringify({ userId: teacherB, role: 'teacher', username: `${PREFIX}tb` }), now, exp);
    insertSession.run(
      tokenAdmin,
      JSON.stringify({ userId: admin, role: 'administrator', username: `${PREFIX}admin` }),
      now,
      exp,
    );
    insertSession.run(
      tokenStudent,
      JSON.stringify({ userId: student, role: 'student', username: `${PREFIX}stu` }),
      now,
      exp,
    );

    db.prepare(
      `INSERT OR REPLACE INTO plugins
        (id, name, manifest, source_code, status, created_at, loader_version)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      pluginUuid,
      'Scope Test Plugin',
      JSON.stringify({ id: manifestId, name: 'Scope Test Plugin' }),
      '',
      'active',
      now,
      'esm',
    );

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
    db.prepare('DELETE FROM plugin_user_scopes WHERE plugin_id = ?').run(pluginUuid);
    db.prepare('DELETE FROM plugins WHERE id = ?').run(pluginUuid);
    for (const token of [tokenA, tokenB, tokenAdmin, tokenStudent]) {
      db.prepare('DELETE FROM client_sessions WHERE id = ?').run(token);
    }
    for (const id of [teacherA, teacherB, admin, student]) {
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
    }
  });

  it('教师 A 停用后：A 的 effective=false，教师 B 与管理员不受影响', async () => {
    const res = await putScope(tokenA, { enabled: false });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true, enabled: false, pluginId: pluginUuid });

    expect(getUserPluginScope(db, pluginUuid, teacherA)).toBe(false);
    expect(getUserPluginScope(db, pluginUuid, teacherB)).toBeUndefined();
    expect(getUserPluginScope(db, pluginUuid, admin)).toBeUndefined();

    const listA = await fetch(`${baseUrl}/api/plugins`, { headers: cookie(tokenA) });
    const listB = await fetch(`${baseUrl}/api/plugins`, { headers: cookie(tokenB) });
    const listAdmin = await fetch(`${baseUrl}/api/plugins`, { headers: cookie(tokenAdmin) });
    const find = (body: ScopeRow[]) => body.find((p) => p.id === pluginUuid);
    const a = find(await listA.json());
    const b = find(await listB.json());
    const adm = find(await listAdmin.json());
    expect(a).toMatchObject({ userEnabled: false, effective: false, status: 'active' });
    expect(b).toMatchObject({ userEnabled: null, effective: true });
    expect(adm).toMatchObject({ userEnabled: null, effective: true });
  });

  it('body 伪造 userId 被忽略：只写当前会话教师那一份', async () => {
    const res = await putScope(tokenB, { enabled: false, userId: admin });
    expect(res.status).toBe(200);
    expect(getUserPluginScope(db, pluginUuid, teacherB)).toBe(false);
    expect(getUserPluginScope(db, pluginUuid, admin)).toBeUndefined();
    expect(getUserPluginScope(db, pluginUuid, teacherA)).toBe(false);
  });

  it('学生调用 my-scope / my-scopes 一律 403', async () => {
    const put = await putScope(tokenStudent, { enabled: false });
    expect(put.status).toBe(403);
    await expect(put.json()).resolves.toMatchObject({ code: 'PLUGIN_SCOPE_FORBIDDEN' });

    const get = await fetch(`${baseUrl}/api/plugins/my-scopes`, { headers: cookie(tokenStudent) });
    expect(get.status).toBe(403);
  });

  it('enabled 必须是布尔值，否则 400', async () => {
    const res = await putScope(tokenA, { enabled: 'false' });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: 'INVALID_ENABLED' });
  });

  it('my-scopes 返回全局已安装插件及个人投影', async () => {
    const res = await fetch(`${baseUrl}/api/plugins/my-scopes`, { headers: cookie(tokenA) });
    expect(res.status).toBe(200);
    const body = await res.json();
    const item = (body.plugins as ScopeRow[]).find((p) => p.id === pluginUuid);
    expect(item).toMatchObject({ manifestId, userEnabled: false, effective: false, globalStatus: 'active' });
  });

  it('全局 disabled 时，个人 enabled=true 仍不生效（不能越过管理员）', async () => {
    db.prepare("UPDATE plugins SET status = 'disabled' WHERE id = ?").run(pluginUuid);
    try {
      const put = await putScope(tokenA, { enabled: true });
      expect(put.status).toBe(200);
      expect(getUserPluginScope(db, pluginUuid, teacherA)).toBe(true);

      const list = await fetch(`${baseUrl}/api/plugins`, { headers: cookie(tokenA) });
      const item = ((await list.json()) as ScopeRow[]).find((p) => p.id === pluginUuid);
      expect(item).toMatchObject({ globalStatus: 'disabled', userEnabled: true, effective: false });
    } finally {
      db.prepare("UPDATE plugins SET status = 'active' WHERE id = ?").run(pluginUuid);
    }
  });

  it('缺偏好行时行为与升级前一致（effective 跟随全局）', async () => {
    db.prepare('DELETE FROM plugin_user_scopes WHERE plugin_id = ? AND user_id = ?').run(pluginUuid, teacherA);
    const list = await fetch(`${baseUrl}/api/plugins`, { headers: cookie(tokenA) });
    const item = ((await list.json()) as ScopeRow[]).find((p) => p.id === pluginUuid);
    expect(item).toMatchObject({ userEnabled: null, effective: true });
  });
});
