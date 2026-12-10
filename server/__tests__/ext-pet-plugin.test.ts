/**
 * ext-pet（Issue IL1B7P · M5）安装与端到端集成测试。
 *
 * 验证「商品 + 履约器 + 插件私有表 + 学生数据钩子」这条接缝：
 * 依赖 ext-points-mall → 商城兑换 pet-food → 宿主履约器发放到背包 → 宠物互动消耗 → 导出/删除。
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
import { buildPetZip } from '../../packages/pet/builder.js';
import { manifestSchema } from '../../packages/core/esm-loader/manifest-schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function uploadZip(baseUrl: string, token: string, buf: Buffer, filename: string) {
  const res = await fetch(`${baseUrl}/api/plugins/upload-zip-raw`, {
    method: 'POST',
    headers: {
      Cookie: `edu_os_token=${token}`,
      'Content-Type': 'application/zip',
      'x-filename': filename,
      'x-allow-unsigned': 'true',
      'x-approve-capabilities': 'student-data:read,student-data:write,reward:manage',
    },
    body: buf,
  });
  const body = (await res.json()) as {
    success?: boolean;
    pluginId?: string;
    error?: string;
    manifest?: { id: string };
  };
  return { status: res.status, body };
}

describe('第三方内容插件: ext-pet 依赖商城 + 履约 + 私有表', () => {
  let app: express.Express;
  let server: Server;
  let baseUrl: string;
  let originalNodeEnv: string | undefined;
  let originalPluginsDir: string;
  let testPluginsDir: string;
  let mallId: string | null = null;
  let petId: string | null = null;

  const adminId = 'usr-pet-admin-01';
  const teacherId = 'usr-pet-teacher-01';
  const studentId = 'stu-pet-student-01';
  const classId = 'cls-pet-class-01';
  const adminToken = 'tok-pet-admin-01';
  const teacherToken = 'tok-pet-teacher-01';
  const studentToken = 'tok-pet-student-01';

  beforeAll(async () => {
    originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    originalPluginsDir = (kernelContainer.pluginHost as unknown as { pluginsDir: string }).pluginsDir;
    testPluginsDir = fs.mkdtempSync(path.resolve(__dirname, '.tmp-plugins-pet-'));
    (kernelContainer.pluginHost as unknown as { pluginsDir: string }).pluginsDir = testPluginsDir;

    ensureTestSchema();
    const db = kernelContainer.db;
    const now = Date.now();

    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(adminId, 'pet_admin', 'hash_admin', 'administrator', '宠物管理员', now);
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(teacherId, 'pet_teacher', 'hash_teacher', 'teacher', '宠物教师', now);
    db.prepare('INSERT OR REPLACE INTO students (id, name, student_number, created_at) VALUES (?, ?, ?, ?)').run(
      studentId,
      '宠物学生',
      'PET-STU-001',
      now,
    );
    db.prepare(
      'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(classId, '电子宠物测试班', 'Pet class', 'pet-pass', teacherId, now);
    db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      studentId,
      now,
    );
    db.prepare(
      `INSERT INTO student_point_logs (id, student_id, class_id, dimension_id, plugin_id, delta_points, reason, created_at)
       VALUES (?, ?, ?, 'reward_credit', NULL, 500, 'seed:pet-test', ?)`,
    ).run('pt-pet-seed-01', studentId, classId, now);

    const sessionData = (userId: string, role: string, extra: Record<string, string> = {}) =>
      JSON.stringify({ userId, role, username: userId, name: userId, ...extra });
    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    insertSession.run(adminToken, sessionData(adminId, 'administrator'), now, now + 86400000);
    insertSession.run(teacherToken, sessionData(teacherId, 'teacher'), now, now + 86400000);
    insertSession.run(studentToken, sessionData(studentId, 'student', { studentId }), now, now + 86400000);

    app = express();
    app.use(express.json());
    kernelContainer.pluginHost.setExpressApp(app);
    registerPluginsRoutes({ app, io: undefined } as never);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const id of [petId, mallId]) {
      if (!id) continue;
      try {
        await kernelContainer.pluginHost.deactivatePlugin(id);
      } catch {
        /* ignore */
      }
      try {
        await kernelContainer.pluginHost.uninstallPlugin(id);
      } catch {
        /* ignore */
      }
    }
    const db = kernelContainer.db;
    db.prepare('DELETE FROM student_point_logs WHERE id = ?').run('pt-pet-seed-01');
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

  const call = (id: string, suffix: string, opts: { method?: string; body?: unknown } = {}) =>
    fetch(`${baseUrl}/api/plugins/${id}${suffix}`, {
      method: opts.method ?? 'GET',
      headers: { Cookie: `edu_os_token=${studentToken}`, 'Content-Type': 'application/json' },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });

  it('1. ZIP 结构与 manifest：依赖商城、view 未被 strip', async () => {
    const buf = await buildPetZip();
    const zip = await JSZip.loadAsync(buf);
    expect(zip.file('storage/pet.html')).not.toBeNull();
    const parsed = manifestSchema.parse(JSON.parse(await zip.file('manifest.json')!.async('string')));
    expect(parsed.id).toBe('ext-pet');
    expect(parsed.pluginDependencies).toEqual(['ext-points-mall']);
    const views = parsed.contributes?.['student.view'] as Array<{ view?: string }> | undefined;
    expect(views?.[0]?.view).toBe('storage/pet.html');
  });

  it('2. 依赖未满足时激活被拒；安装并激活商城后可以激活', async () => {
    const petZip = await buildPetZip();
    const up = await uploadZip(baseUrl, adminToken, petZip, 'ext-pet-0.1.0.zip');
    expect(up.status).toBe(200);
    petId = up.body.pluginId ?? null;
    expect(petId).toBeTruthy();
    await expect(kernelContainer.pluginHost.activatePlugin(petId!)).rejects.toBeTruthy();

    const mallZip = await buildPointsMallZip();
    const mallUp = await uploadZip(baseUrl, adminToken, mallZip, 'ext-points-mall-0.1.0.zip');
    expect(mallUp.status).toBe(200);
    mallId = mallUp.body.pluginId ?? null;
    expect(mallId).toBeTruthy();
    await kernelContainer.pluginHost.activatePlugin(mallId!);
    expect(kernelContainer.pluginHost.getPluginState(mallId!)).toBe('active');

    await kernelContainer.pluginHost.activatePlugin(petId!);
    expect(kernelContainer.pluginHost.getPluginState(petId!)).toBe('active');
    expect(fs.existsSync(path.join(testPluginsDir, petId!, 'storage', 'pet.html'))).toBe(true);
  });

  it('3. 激活后自动注册 3 个自有商品（fulfillment_kind = pet-item）', async () => {
    const res = await call(mallId!, '/catalog');
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      items: Array<{ id: string; fulfillmentKind: string; sourcePluginId: string }>;
    };
    const ids = data.items.filter((i) => i.sourcePluginId === 'ext-pet').map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['pet-food', 'pet-toy', 'pet-evolve']));
    expect(data.items.find((i) => i.id === 'pet-food')?.fulfillmentKind).toBe('pet-item');
  });

  it('4. 商城兑换 → 履约器发放到背包；互动消耗道具', async () => {
    const redeem = await call(mallId!, '/redeem', {
      method: 'POST',
      body: { rewardId: 'pet-food', classId, idempotencyKey: 'pet-key-1' },
    });
    expect(redeem.status).toBe(200);

    // 履约是异步的：轮询宠物背包
    let food = 0;
    for (let i = 0; i < 25 && food < 1; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const res = await call(petId!, '/pet');
      const data = (await res.json()) as { inventory: Array<{ itemId: string; quantity: number }> };
      food = data.inventory.find((r) => r.itemId === 'pet-food')?.quantity ?? 0;
    }
    expect(food).toBeGreaterThanOrEqual(1);

    const fed = await call(petId!, '/interact', { method: 'POST', body: { action: 'feed' } });
    expect(fed.status).toBe(200);
    const fedBody = (await fed.json()) as {
      pet: { hunger: number };
      inventory: Array<{ itemId: string; quantity: number }>;
    };
    expect(fedBody.pet.hunger).toBeGreaterThan(50);
    expect(fedBody.inventory.find((r) => r.itemId === 'pet-food')?.quantity ?? 0).toBe(food - 1);

    const empty = await call(petId!, '/interact', { method: 'POST', body: { action: 'play' } });
    expect(empty.status).toBe(409);
    const emptyBody = (await empty.json()) as { code?: string };
    expect(emptyBody.code).toBe('NO_ITEM');
  });

  it('5. 学生数据导出与删除钩子', async () => {
    const exported = await kernelContainer.pluginHost.exportStudentDataFromPlugins(studentId);
    const petExport = exported['ext-pet'];
    expect(petExport?.status).toBe('ok');
    expect(petExport?.data).toBeTruthy();

    const deleted = await kernelContainer.pluginHost.deleteStudentDataFromPlugins(studentId);
    expect(deleted['ext-pet']?.success).toBe(true);
    const res = await call(petId!, '/pet');
    const data = (await res.json()) as { inventory: unknown[] };
    expect(data.inventory).toEqual([]);
  });
});
