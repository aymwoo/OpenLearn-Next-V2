/**
 * ext-points-mall（Issue IL1B7P · M4）安装与端到端集成测试。
 *
 * 覆盖 plan 里的验收口径：ZIP 结构（storage/mall.html + view 不被 strip）、
 * 真实安装激活、学生视角的 余额 / 目录 / 兑换 / 我的兑换、教师商品管理、
 * 以及角色隔离（学生不能进商品管理）与幂等兑换。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { fileURLToPath } from 'node:url';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { ensureTestSchema } from './helpers/test-schema.js';
import { registerPluginsRoutes } from '../routes/plugins.js';
import { buildPointsMallZip } from '../../packages/points-mall/builder.js';
import { manifestSchema } from '../../packages/core/esm-loader/manifest-schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('第三方商城插件: ext-points-mall 安装与全功能集成', () => {
  let app: express.Express;
  let server: Server;
  let baseUrl: string;
  let originalNodeEnv: string | undefined;
  let originalPluginsDir: string;
  let testPluginsDir: string;
  let installedPluginId: string | null = null;

  const adminId = 'usr-mall-admin-01';
  const teacherId = 'usr-mall-teacher-01';
  const studentId = 'stu-mall-student-01';
  const classId = 'cls-mall-class-01';
  const adminToken = 'tok-mall-admin-01';
  const teacherToken = 'tok-mall-teacher-01';
  const studentToken = 'tok-mall-student-01';
  const authCookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });

  beforeAll(async () => {
    originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    originalPluginsDir = (kernelContainer.pluginHost as unknown as { pluginsDir: string }).pluginsDir;
    testPluginsDir = fs.mkdtempSync(path.resolve(__dirname, '.tmp-plugins-mall-'));
    (kernelContainer.pluginHost as unknown as { pluginsDir: string }).pluginsDir = testPluginsDir;

    ensureTestSchema();
    const db = kernelContainer.db;
    const now = Date.now();

    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(adminId, 'mall_admin', 'hash_admin', 'administrator', '商城管理员', now);
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(teacherId, 'mall_teacher', 'hash_teacher', 'teacher', '商城教师', now);
    db.prepare('INSERT OR REPLACE INTO students (id, name, student_number, created_at) VALUES (?, ?, ?, ?)').run(
      studentId,
      '商城学生',
      'MALL-STU-001',
      now,
    );
    db.prepare(
      'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(classId, '积分商城测试班', 'Mall class', 'mall-pass', teacherId, now);
    db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      studentId,
      now,
    );

    const sessionData = (userId: string, role: string, extra: Record<string, string> = {}) =>
      JSON.stringify({ userId, role, username: userId, name: userId, ...extra });
    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    insertSession.run(adminToken, sessionData(adminId, 'administrator'), now, now + 86400000);
    insertSession.run(teacherToken, sessionData(teacherId, 'teacher'), now, now + 86400000);
    insertSession.run(studentToken, sessionData(studentId, 'student', { studentId }), now, now + 86400000);

    // 种子：学生已有 100 商城积分（reward_credit）
    db.prepare(
      `INSERT INTO student_point_logs (id, student_id, class_id, dimension_id, plugin_id, delta_points, reason, created_at)
       VALUES (?, ?, ?, 'reward_credit', NULL, 100, 'seed:mall-test', ?)`,
    ).run('pt-mall-seed-01', studentId, classId, now);

    app = express();
    app.use(express.json());
    kernelContainer.pluginHost.setExpressApp(app);
    registerPluginsRoutes({ app, io: undefined } as never);

    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (installedPluginId) {
      try {
        await kernelContainer.pluginHost.deactivatePlugin(installedPluginId);
      } catch {
        /* ignore */
      }
      try {
        await kernelContainer.pluginHost.uninstallPlugin(installedPluginId);
      } catch {
        /* ignore */
      }
    }
    const db = kernelContainer.db;
    db.prepare('DELETE FROM student_point_logs WHERE id = ?').run('pt-mall-seed-01');
    db.prepare('DELETE FROM class_students WHERE class_id = ?').run(classId);
    db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
    db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(adminId, teacherId);
    db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?)').run(adminToken, teacherToken, studentToken);
    if (originalPluginsDir)
      (kernelContainer.pluginHost as unknown as { pluginsDir: string }).pluginsDir = originalPluginsDir;
    if (testPluginsDir && fs.existsSync(testPluginsDir)) fs.rmSync(testPluginsDir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (originalNodeEnv !== undefined) process.env.NODE_ENV = originalNodeEnv;
    else delete process.env.NODE_ENV;
  });

  const url = (suffix: string) => `${baseUrl}/api/plugins/${installedPluginId}${suffix}`;
  const call = async (suffix: string, opts: { method?: string; token: string; body?: unknown }) => {
    const res = await fetch(url(suffix), {
      method: opts.method ?? 'GET',
      headers: { ...authCookie(opts.token), 'Content-Type': 'application/json' },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    return res;
  };

  it('1. ZIP 结构：manifest / index.js / storage/mall.html，且 view 未被 strip', async () => {
    const buf = await buildPointsMallZip();
    expect(buf.length).toBeGreaterThan(1000);
    const zip = await JSZip.loadAsync(buf);
    expect(zip.file('manifest.json')).not.toBeNull();
    expect(zip.file('index.js')).not.toBeNull();
    expect(zip.file('storage/mall.html')).not.toBeNull();
    expect(zip.file('storage/admin.html')).not.toBeNull();

    const parsed = manifestSchema.parse(JSON.parse(await zip.file('manifest.json')!.async('string')));
    expect(parsed.id).toBe('ext-points-mall');
    const views = parsed.contributes?.['student.view'] as Array<{ view?: string }> | undefined;
    expect(views?.[0]?.view).toBe('storage/mall.html');
    const panels = parsed.contributes?.['teacher.panel'] as Array<{ title?: string; view?: string }> | undefined;
    expect(panels?.[0]?.title).toBe('积分商城管理');
    expect(panels?.[0]?.view).toBe('storage/admin.html');
    expect(parsed.capabilitiesProposed).toContain('reward:manage');
    expect(parsed.api?.routes?.some((r) => r.path === '/redeem' && r.method === 'POST')).toBe(true);
  });

  it('2. 真实安装：upload-zip-raw + 激活，storage/mall.html 落盘', async () => {
    const buf = await buildPointsMallZip();
    const res = await fetch(`${baseUrl}/api/plugins/upload-zip-raw`, {
      method: 'POST',
      headers: {
        ...authCookie(adminToken),
        'Content-Type': 'application/zip',
        'x-filename': 'ext-points-mall-0.1.0.zip',
        'x-allow-unsigned': 'true',
        'x-approve-capabilities': 'student-data:read,student-data:write,reward:manage',
      },
      body: buf,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; pluginId: string; manifest: { id: string } };
    expect(body.success).toBe(true);
    expect(body.manifest.id).toBe('ext-points-mall');
    installedPluginId = body.pluginId;

    await kernelContainer.pluginHost.activatePlugin(installedPluginId);
    expect(kernelContainer.pluginHost.getPluginState(installedPluginId)).toBe('active');
    expect(fs.existsSync(path.join(testPluginsDir, installedPluginId, 'storage', 'mall.html'))).toBe(true);
    expect(fs.existsSync(path.join(testPluginsDir, installedPluginId, 'storage', 'admin.html'))).toBe(true);
  });

  it('3. 我的班级：学生可读自己所属班级，教师被角色策略拒绝', async () => {
    const res = await call('/classes', { token: studentToken });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { classes: Array<{ id: string; name: string }> };
    expect(data.classes.map((c) => c.id)).toEqual([classId]);
    // 不泄露班级口令
    expect(JSON.stringify(data)).not.toContain('mall-pass');

    const teacherRes = await call('/classes', { token: teacherToken });
    expect(teacherRes.status).toBe(403);
  });

  it('4. 商品管理：教师创建的商品归属插件自身 source_plugin_id', async () => {
    const res = await call('/items', {
      method: 'POST',
      token: teacherToken,
      body: { id: 'mall-item-01', name: '文具礼包', costPoints: 40, stock: 5, type: 'physical' },
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { item: { id: string; sourcePluginId: string | null; costPoints: number } };
    expect(data.item.id).toBe('mall-item-01');
    expect(data.item.sourcePluginId).toBe('ext-points-mall');
    expect(data.item.costPoints).toBe(40);

    // 学生无权创建商品
    const denied = await call('/items', {
      method: 'POST',
      token: studentToken,
      body: { id: 'mall-item-02', name: '越权商品', costPoints: 1 },
    });
    expect(denied.status).toBe(403);
  });

  it('5. 余额：默认 reward_credit，显式传班外 classId 被拒', async () => {
    const res = await call('/balance', { token: studentToken });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { balance: number; classId: string; dimensionId: string };
    expect(data.balance).toBe(100);
    expect(data.classId).toBe(classId);
    expect(data.dimensionId).toBe('reward_credit');

    const wrongClass = await call('/balance?classId=cls-other', { token: studentToken });
    expect(wrongClass.status).toBe(403);
  });

  it('6. 目录 / 兑换 / 我的兑换 / 幂等', async () => {
    const catalogRes = await call('/catalog', { token: studentToken });
    expect(catalogRes.status).toBe(200);
    const catalog = (await catalogRes.json()) as { items: Array<{ id: string }> };
    expect(catalog.items.some((i) => i.id === 'mall-item-01')).toBe(true);

    const redeemRes = await call('/redeem', {
      method: 'POST',
      token: studentToken,
      body: { rewardId: 'mall-item-01', classId, idempotencyKey: 'mall-test-key-1' },
    });
    expect(redeemRes.status).toBe(200);
    const redeemed = (await redeemRes.json()) as { ok: boolean; balanceAfter: number; redemptionId: string };
    expect(redeemed.ok).toBe(true);
    expect(redeemed.balanceAfter).toBe(60);

    // 同一幂等键重放：不再扣分
    const replay = await call('/redeem', {
      method: 'POST',
      token: studentToken,
      body: { rewardId: 'mall-item-01', classId, idempotencyKey: 'mall-test-key-1' },
    });
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as { idempotentHit?: boolean; balanceAfter?: number };
    expect(replayBody.balanceAfter).toBe(60);

    const redsRes = await call('/redemptions', { token: studentToken });
    expect(redsRes.status).toBe(200);
    const reds = (await redsRes.json()) as { items: Array<{ rewardId: string; costPoints: number }> };
    expect(reds.items.some((r) => r.rewardId === 'mall-item-01' && r.costPoints === 40)).toBe(true);

    const balanceRes = await call('/balance', { token: studentToken });
    const balance = (await balanceRes.json()) as { balance: number };
    expect(balance.balance).toBe(60);
  });

  it('7. 教师管理面：列出自有商品、改价/库存/限购、上下架生效', async () => {
    const listRes = await call('/admin/items', { token: teacherToken });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { items: Array<{ id: string; costPoints: number; status: string }> };
    expect(list.items.some((i) => i.id === 'mall-item-01')).toBe(true);

    // 学生无权访问管理清单
    expect((await call('/admin/items', { token: studentToken })).status).toBe(403);

    const upd = await call('/admin/items/mall-item-01/update', {
      method: 'POST',
      token: teacherToken,
      body: { costPoints: 55, stock: 2, perUserLimit: 1 },
    });
    expect(upd.status).toBe(200);
    const updated = (await upd.json()) as { item: { costPoints: number; stock: number; perUserLimit: number } };
    expect(updated.item.costPoints).toBe(55);
    expect(updated.item.stock).toBe(2);
    expect(updated.item.perUserLimit).toBe(1);

    // 空 patch 被拒
    const empty = await call('/admin/items/mall-item-01/update', { method: 'POST', token: teacherToken, body: {} });
    expect(empty.status).toBe(400);

    // 下架后学生目录看不到
    const off = await call('/admin/items/mall-item-01/status', {
      method: 'POST',
      token: teacherToken,
      body: { status: 'inactive' },
    });
    expect(off.status).toBe(200);
    const catalogAfter = (await (await call('/catalog', { token: studentToken })).json()) as {
      items: Array<{ id: string }>;
    };
    expect(catalogAfter.items.some((i) => i.id === 'mall-item-01')).toBe(false);

    const adminList = (await (await call('/admin/items', { token: teacherToken })).json()) as {
      items: Array<{ id: string; status: string }>;
    };
    expect(adminList.items.find((i) => i.id === 'mall-item-01')?.status).toBe('inactive');

    // 重新上架
    const on = await call('/admin/items/mall-item-01/status', {
      method: 'POST',
      token: teacherToken,
      body: { status: 'active' },
    });
    expect(on.status).toBe(200);
    const catalogAgain = (await (await call('/catalog', { token: studentToken })).json()) as {
      items: Array<{ id: string }>;
    };
    expect(catalogAgain.items.some((i) => i.id === 'mall-item-01')).toBe(true);
  });

  it('8. 归属由宿主注入：管理员经插件端点建的商品也归插件，管理端点可操作', async () => {
    const created = await call('/items', {
      method: 'POST',
      token: adminToken,
      body: { id: 'mall-admin-made-item', name: '管理员代建商品', costPoints: 10 },
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as { item: { sourcePluginId: string | null } };
    // owner 由宿主按插件身份强制注入，与调用者是不是管理员无关
    expect(body.item.sourcePluginId).toBe('ext-points-mall');

    const status = await call('/admin/items/mall-admin-made-item/status', {
      method: 'POST',
      token: teacherToken,
      body: { status: 'inactive' },
    });
    expect(status.status).toBe(200);
  });
});
