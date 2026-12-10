/**
 * ext-mini-game（Issue IL1B7P · M6）安装与端到端集成测试。
 *
 * 目的与 M5 相同但内容不同：验证「换一个内容，同样零宿主改动」。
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
import { buildMiniGameZip } from '../../packages/mini-game/builder.js';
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
  return { status: res.status, body: (await res.json()) as { pluginId?: string; manifest?: { id: string } } };
}

describe('第三方内容插件: ext-mini-game 复用商城与履约', () => {
  let server: Server;
  let baseUrl: string;
  let originalNodeEnv: string | undefined;
  let originalPluginsDir: string;
  let testPluginsDir: string;
  let mallId: string | null = null;
  let gameId: string | null = null;

  const adminId = 'usr-game-admin-01';
  const teacherId = 'usr-game-teacher-01';
  const studentId = 'stu-game-student-01';
  const classId = 'cls-game-class-01';
  const adminToken = 'tok-game-admin-01';
  const teacherToken = 'tok-game-teacher-01';
  const studentToken = 'tok-game-student-01';

  beforeAll(async () => {
    originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    originalPluginsDir = (kernelContainer.pluginHost as unknown as { pluginsDir: string }).pluginsDir;
    testPluginsDir = fs.mkdtempSync(path.resolve(__dirname, '.tmp-plugins-game-'));
    (kernelContainer.pluginHost as unknown as { pluginsDir: string }).pluginsDir = testPluginsDir;

    ensureTestSchema();
    const db = kernelContainer.db;
    const now = Date.now();
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(adminId, 'game_admin', 'hash_admin', 'administrator', '游戏管理员', now);
    db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(teacherId, 'game_teacher', 'hash_teacher', 'teacher', '游戏教师', now);
    db.prepare('INSERT OR REPLACE INTO students (id, name, student_number, created_at) VALUES (?, ?, ?, ?)').run(
      studentId,
      '游戏学生',
      'GAME-STU-001',
      now,
    );
    db.prepare(
      'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(classId, '小游戏测试班', 'Game class', 'game-pass', teacherId, now);
    db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      classId,
      studentId,
      now,
    );
    db.prepare(
      `INSERT INTO student_point_logs (id, student_id, class_id, dimension_id, plugin_id, delta_points, reason, created_at)
       VALUES (?, ?, ?, 'reward_credit', NULL, 300, 'seed:game-test', ?)`,
    ).run('pt-game-seed-01', studentId, classId, now);

    const sessionData = (userId: string, role: string, extra: Record<string, string> = {}) =>
      JSON.stringify({ userId, role, username: userId, name: userId, ...extra });
    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    insertSession.run(adminToken, sessionData(adminId, 'administrator'), now, now + 86400000);
    insertSession.run(teacherToken, sessionData(teacherId, 'teacher'), now, now + 86400000);
    insertSession.run(studentToken, sessionData(studentId, 'student', { studentId }), now, now + 86400000);

    const app = express();
    app.use(express.json());
    kernelContainer.pluginHost.setExpressApp(app);
    registerPluginsRoutes({ app, io: undefined } as never);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const id of [gameId, mallId]) {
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
    db.prepare('DELETE FROM student_point_logs WHERE id = ?').run('pt-game-seed-01');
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

  const ticketsOf = async () => {
    const res = await call(gameId!, '/game');
    const data = (await res.json()) as { tickets: number };
    return data.tickets;
  };

  it('1. ZIP 结构与 manifest', async () => {
    const zip = await JSZip.loadAsync(await buildMiniGameZip());
    expect(zip.file('storage/game.html')).not.toBeNull();
    const parsed = manifestSchema.parse(JSON.parse(await zip.file('manifest.json')!.async('string')));
    expect(parsed.id).toBe('ext-mini-game');
    expect(parsed.pluginDependencies).toEqual(['ext-points-mall']);
    const views = parsed.contributes?.['student.view'] as Array<{ view?: string }> | undefined;
    expect(views?.[0]?.view).toBe('storage/game.html');
  });

  it('2. 依赖未满足时激活被拒；装好商城后可激活', async () => {
    const up = await uploadZip(baseUrl, adminToken, await buildMiniGameZip(), 'ext-mini-game-0.1.0.zip');
    expect(up.status).toBe(200);
    gameId = up.body.pluginId ?? null;
    expect(gameId).toBeTruthy();
    await expect(kernelContainer.pluginHost.activatePlugin(gameId!)).rejects.toBeTruthy();

    const mallUp = await uploadZip(baseUrl, adminToken, await buildPointsMallZip(), 'ext-points-mall-0.1.0.zip');
    expect(mallUp.status).toBe(200);
    mallId = mallUp.body.pluginId ?? null;
    await kernelContainer.pluginHost.activatePlugin(mallId!);
    await kernelContainer.pluginHost.activatePlugin(gameId!);
    expect(kernelContainer.pluginHost.getPluginState(gameId!)).toBe('active');
    expect(fs.existsSync(path.join(testPluginsDir, gameId!, 'storage', 'game.html'))).toBe(true);
  });

  it('3. 自动注册游戏券商品（fulfillment_kind = game-item）', async () => {
    const res = await call(mallId!, '/catalog');
    const data = (await res.json()) as {
      items: Array<{ id: string; fulfillmentKind: string; sourcePluginId: string }>;
    };
    const ticket = data.items.find((i) => i.id === 'game-ticket');
    expect(ticket?.sourcePluginId).toBe('ext-mini-game');
    expect(ticket?.fulfillmentKind).toBe('game-item');
  });

  it('4. 兑换游戏券 → 履约发放 → 结算扣券与最佳成绩', async () => {
    const redeem = await call(mallId!, '/redeem', {
      method: 'POST',
      body: { rewardId: 'game-ticket', classId, idempotencyKey: 'game-key-1' },
    });
    expect(redeem.status).toBe(200);

    let tickets = 0;
    for (let i = 0; i < 25 && tickets < 1; i++) {
      await new Promise((r) => setTimeout(r, 100));
      tickets = await ticketsOf();
    }
    expect(tickets).toBeGreaterThanOrEqual(1);

    const first = await call(gameId!, '/play', { method: 'POST', body: { score: 12 } });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      profile: { bestScore: number; plays: number };
      tickets: number;
      newBest: boolean;
    };
    expect(firstBody.profile.bestScore).toBe(12);
    expect(firstBody.profile.plays).toBe(1);
    expect(firstBody.newBest).toBe(true);
    expect(firstBody.tickets).toBe(tickets - 1);

    // 没有券时不能再玩
    const blocked = await call(gameId!, '/play', { method: 'POST', body: { score: 5 } });
    expect(blocked.status).toBe(409);
    const blockedBody = (await blocked.json()) as { code?: string };
    expect(blockedBody.code).toBe('NO_TICKET');

    // 非法分数被拒
    const invalid = await call(gameId!, '/play', { method: 'POST', body: { score: 9999 } });
    expect(invalid.status).toBe(400);
    const invalidBody = (await invalid.json()) as { code?: string };
    expect(invalidBody.code).toBe('INVALID_SCORE');
  });

  it('5. 学生数据导出与删除', async () => {
    const exported = await kernelContainer.pluginHost.exportStudentDataFromPlugins(studentId);
    const gameExport = exported['ext-mini-game'];
    expect(gameExport?.status).toBe('ok');
    expect(gameExport?.data).toBeTruthy();

    const deleted = await kernelContainer.pluginHost.deleteStudentDataFromPlugins(studentId);
    expect(deleted['ext-mini-game']?.success).toBe(true);
    const res = await call(gameId!, '/game');
    const data = (await res.json()) as { profile: { plays: number; bestScore: number }; tickets: number };
    // 删除后重新建档：成绩与票数归零
    expect(data.profile.plays).toBe(0);
    expect(data.profile.bestScore).toBe(0);
    expect(data.tickets).toBe(0);
  });
});
