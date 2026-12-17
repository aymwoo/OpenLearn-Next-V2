/**
 * 高风险域权限矩阵（P2-3）。
 *
 * 名册（/api/classes*）与插件管理（/api/plugins*、/api/admin/logs）是越权成本最高
 * 的两组端点：前者能改班级归属与学生花名册，后者能装载/停用任意插件代码。
 * 每个入选端点至少覆盖四种身份：未登录 / 学生 / 非归属教师 / 管理员。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { type RequestHandler } from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import type Database from 'better-sqlite3';
import { registerRosterRoutes } from '../routes/roster.js';
import { registerPluginsRoutes } from '../routes/plugins.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { ensureTestSchema } from './helpers/test-schema.js';

describe('名册 / 插件管理端点权限矩阵（P2-3）', () => {
  let server: Server;
  let baseUrl: string;
  const db = kernelContainer.db as unknown as Database.Database;

  const ownerId = 'usr-matrix-owner';
  const otherId = 'usr-matrix-other';
  const studentId = 'stu-matrix-1';
  const adminId = 'usr-matrix-admin';
  const ownerToken = 'tok-matrix-owner';
  const otherToken = 'tok-matrix-other';
  const studentToken = 'tok-matrix-student';
  const adminToken = 'tok-matrix-admin';

  const ownedClass = 'cls-matrix-owned';
  const otherClass = 'cls-matrix-other';

  const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });

  const call = (method: string, path: string, token: string | null, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: token
        ? { 'Content-Type': 'application/json', ...cookie(token) }
        : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    ensureTestSchema();
    const now = Date.now();
    const expiresAt = now + 60 * 60 * 1000;

    const insertUser = db.prepare(
      'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertUser.run(ownerId, 'matrix_owner', 'x', 'teacher', '归属教师', now);
    insertUser.run(otherId, 'matrix_other', 'x', 'teacher', '非归属教师', now);
    insertUser.run(studentId, 'matrix_student', 'x', 'student', '测试学生', now);
    insertUser.run(adminId, 'matrix_admin', 'x', 'administrator', '管理员', now);

    const insertSession = db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    insertSession.run(
      ownerToken,
      JSON.stringify({ userId: ownerId, role: 'teacher', username: 'matrix_owner' }),
      now,
      expiresAt,
    );
    insertSession.run(
      otherToken,
      JSON.stringify({ userId: otherId, role: 'teacher', username: 'matrix_other' }),
      now,
      expiresAt,
    );
    insertSession.run(
      studentToken,
      JSON.stringify({ userId: studentId, role: 'student', username: 'matrix_student', studentId }),
      now,
      expiresAt,
    );
    insertSession.run(
      adminToken,
      JSON.stringify({ userId: adminId, role: 'administrator', username: 'matrix_admin' }),
      now,
      expiresAt,
    );

    db.prepare('INSERT OR REPLACE INTO students (id, student_number, name, created_at) VALUES (?, ?, ?, ?)').run(
      studentId,
      'MTX-001',
      '测试学生',
      now,
    );
    db.prepare('INSERT OR REPLACE INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
      ownedClass,
      '归属教师班级',
      ownerId,
      now,
    );
    db.prepare('INSERT OR REPLACE INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
      otherClass,
      '非归属教师班级',
      otherId,
      now,
    );
    db.prepare('INSERT OR REPLACE INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
      ownedClass,
      studentId,
      now,
    );

    const app = express();
    app.use(express.json());
    const io = { emit: () => {}, to: () => ({ emit: () => {} }) };
    const passThrough: RequestHandler = (_req, _res, next) => next();
    registerRosterRoutes({
      app,
      io,
      loginLimiter: passThrough,
    } as unknown as Parameters<typeof registerRosterRoutes>[0]);
    registerPluginsRoutes({
      app,
      io,
      aiLimiter: undefined,
    } as unknown as Parameters<typeof registerPluginsRoutes>[0]);

    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    db.prepare('DELETE FROM class_students WHERE class_id IN (?, ?)').run(ownedClass, otherClass);
    db.prepare('DELETE FROM classes WHERE id IN (?, ?)').run(ownedClass, otherClass);
    db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
    db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?, ?, ?)').run(
      ownerToken,
      otherToken,
      studentToken,
      adminToken,
    );
    db.prepare('DELETE FROM users WHERE id IN (?, ?, ?, ?)').run(ownerId, otherId, studentId, adminId);
  });

  it('PUT /api/classes/:id：未登录 401 / 学生 403 / 非归属教师 403 / 归属教师 200', async () => {
    const url = `/api/classes/${ownedClass}`;
    const body = { description: '权限矩阵更新' };

    expect((await call('PUT', url, null, body)).status).toBe(401);
    expect((await call('PUT', url, studentToken, body)).status).toBe(403);
    expect((await call('PUT', url, otherToken, body)).status).toBe(403);
    expect((await call('PUT', url, ownerToken, body)).status).toBe(200);
  });

  it('GET /api/classes/:id/students：非归属教师 403，在班学生/归属教师/管理员 200', async () => {
    const url = `/api/classes/${ownedClass}/students`;

    expect((await call('GET', url, null)).status).toBe(401);
    expect((await call('GET', url, otherToken)).status).toBe(403);
    expect((await call('GET', url, studentToken)).status).toBe(200);
    expect((await call('GET', url, ownerToken)).status).toBe(200);
    expect((await call('GET', url, adminToken)).status).toBe(200);
  });

  it('GET /api/plugins/isolation-policy：仅管理员可读', async () => {
    const url = '/api/plugins/isolation-policy?manifestId=matrix-test-plugin';

    expect((await call('GET', url, null)).status).toBe(401);
    expect((await call('GET', url, studentToken)).status).toBe(403);
    expect((await call('GET', url, otherToken)).status).toBe(403);
    expect((await call('GET', url, adminToken)).status).toBe(200);
  });

  it('GET /api/plugins/platform-compat：仅管理员可读', async () => {
    const url = '/api/plugins/platform-compat';

    expect((await call('GET', url, null)).status).toBe(401);
    expect((await call('GET', url, studentToken)).status).toBe(403);
    expect((await call('GET', url, ownerToken)).status).toBe(403);
    expect((await call('GET', url, adminToken)).status).toBe(200);
  });

  it('GET /api/admin/logs：仅管理员可读', async () => {
    const url = '/api/admin/logs?limit=5';

    expect((await call('GET', url, null)).status).toBe(401);
    expect((await call('GET', url, studentToken)).status).toBe(403);
    expect((await call('GET', url, ownerToken)).status).toBe(403);
    expect((await call('GET', url, adminToken)).status).toBe(200);
  });
});
