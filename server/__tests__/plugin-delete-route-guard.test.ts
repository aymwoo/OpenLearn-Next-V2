/**
 * Issue IKWCBP 回归：`DELETE /api/plugins/:id(*)` 不得吞掉插件子路径。
 *
 * 背景：同文件的 `GET /api/plugins/:id(*)` 早在 G-3 就为「多段 manifest.id + 子路径」
 * 做过避让（含 `/` 时 `next()` 交给插件 RESTful 网关），但 DELETE 通配没有 ——
 * 删除插件自定义资源（如 `DELETE /api/plugins/<id>/items`）会被当成
 * 「插件 id = <id>/items」直接走卸载：目标数据没删、响应还回 success，
 * 并写一条误导性的卸载审计。这里同时锁住「注册顺序契约」与端到端行为。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { registerPluginsRoutes } from '../routes/plugins.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROUTES_SRC = fs.readFileSync(path.resolve(__dirname, '../routes/plugins.ts'), 'utf-8');

/** 取 `app.<method>('<path>'` 起至实参列表右括号的完整声明（与 plugin-route-auth 同口径）。 */
function declaration(method: string, routePath: string): string {
  const re = new RegExp(`app\\.${method}\\(\\s*'${routePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`);
  const m = re.exec(ROUTES_SRC);
  if (!m) return '';
  let depth = 0;
  for (let i = m.index; i < ROUTES_SRC.length; i++) {
    if (ROUTES_SRC[i] === '(') depth++;
    else if (ROUTES_SRC[i] === ')') {
      depth--;
      if (depth === 0) return ROUTES_SRC.slice(m.index, i + 1);
    }
  }
  return ROUTES_SRC.slice(m.index, m.index + 300);
}

describe('IKWCBP · DELETE 通配路由与插件子路径', () => {
  const pluginUuid = 'uuid-ikwcbp-guard';
  const manifestId = 'ext-ikwcbp-guard';
  const adminId = 'usr-ikwcbp-admin';
  const adminToken = 'tok-ikwcbp-admin';
  let pluginDir: string;
  let server: Server;
  let baseUrl: string;

  const pluginRow = () =>
    kernelContainer.db.prepare('SELECT id FROM plugins WHERE id = ?').get(pluginUuid) as { id: string } | undefined;

  beforeAll(async () => {
    await kernelContainer.ready;
    const db = kernelContainer.db;
    const now = Date.now();

    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(adminId, 'ikwcbp_admin', 'pwd', 'administrator', 'IKWCBP 管理员', now);
    db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(
      adminToken,
      JSON.stringify({ userId: adminId, role: 'administrator', username: 'ikwcbp_admin' }),
      now,
      now + 86_400_000,
    );

    pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ikwcbp-plugin-'));
    db.prepare(
      `INSERT OR REPLACE INTO plugins (id, name, manifest, source_code, status, created_at, file_path, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      pluginUuid,
      'IKWCBP 守卫插件',
      JSON.stringify({ id: manifestId, name: 'IKWCBP 守卫插件', version: '1.0.0' }),
      'export default {};',
      'inactive',
      now,
      path.join(pluginDir, 'index.js'),
      now,
    );

    const app = express();
    app.use(express.json());
    registerPluginsRoutes({ app, io: { emit: () => {} } } as any);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    try {
      kernelContainer.db.prepare('DELETE FROM plugins WHERE id = ?').run(pluginUuid);
      kernelContainer.db.prepare('DELETE FROM client_sessions WHERE id = ?').run(adminToken);
      kernelContainer.db.prepare('DELETE FROM users WHERE id = ?').run(adminId);
    } catch {
      /* 测试库清理失败不影响结论 */
    }
    fs.rmSync(pluginDir, { recursive: true, force: true });
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const del = (p: string) =>
    fetch(`${baseUrl}${p}`, { method: 'DELETE', headers: { Cookie: `edu_os_token=${adminToken}` } });

  it('子路径避让写在 requireAuth 之前，且精确 id 仍限定管理员', () => {
    const decl = declaration('delete', '/api/plugins/:id(*)');
    expect(decl).not.toBe('');
    const slash = decl.indexOf("includes('/')");
    const bypass = decl.indexOf("next('route')");
    const auth = decl.indexOf("requireAuth('administrator')");
    expect(slash).toBeGreaterThan(-1);
    // 必须是 next('route')：next() 会继续跑本路由的 requireAuth，
    // 把网关对教师/学生开放的 DELETE 端点打成 403
    expect(bypass).toBeGreaterThan(slash);
    expect(auth).toBeGreaterThan(bypass);
  });

  it('DELETE /api/plugins/<id>/<子路径> 交给插件网关，不触发卸载', async () => {
    const res = await del(`/api/plugins/${pluginUuid}/items`);
    const body = (await res.json()) as { error?: string };
    // 网关的「插件未激活」响应（而不是卸载链路的状态机错误）
    expect(res.status).toBe(404);
    expect(body.error).toMatch(/not found or not active/);
    expect(pluginRow()).toBeTruthy();
  });

  it('DELETE /api/plugins/<id> 仍是卸载，且只有管理员能调', async () => {
    const teacher = await fetch(`${baseUrl}/api/plugins/${pluginUuid}`, {
      method: 'DELETE',
      headers: { Cookie: 'edu_os_token=tok-ikwcbp-teacher' },
    });
    expect(teacher.status).toBe(401);

    const res = await del(`/api/plugins/${pluginUuid}`);
    expect(res.status).toBe(200);
    expect(pluginRow()).toBeFalsy();
  });
});
