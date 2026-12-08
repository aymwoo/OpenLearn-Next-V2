/**
 * 积分商城 M1 端到端口径回归（R2 / G11）。
 *
 * 规划实测：教师端实际发的维度（logic_clarity / creative_bonus / ...）与
 * 兑换和余额默认的 reward_credit 完全不相交，商城余额按现状恒为 0。
 * M1 的决议是「教师发分时显式选择商城货币维度」——本用例走教师发分的
 * 真实 HTTP 路径，确认选了 reward_credit 之后学生商城余额 > 0。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Database } from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerGradingRoutes } from '../routes/grading.js';
import { registerRosterRoutes } from '../routes/roster.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { PointsLedgerService } from '../../packages/core/di/points-ledger-service.js';
import { CreditRedemptionService } from '../../packages/core/di/credit-redemption-service.js';

const db = kernelContainer.db;
const TEACHER_ID = 'usr-pm-wallet-teacher';
const TEACHER_NAME = 'pm_wallet_teacher';
const STUDENT_ID = 'stu-pm-wallet';
const CLASS_ID = 'cls-pm-wallet';

let server: Server;
let baseUrl = '';
let teacherToken = '';

beforeAll(async () => {
  const now = Date.now();
  db.prepare('DELETE FROM users WHERE id = ?').run(TEACHER_ID);
  db.prepare('INSERT INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    TEACHER_ID,
    TEACHER_NAME,
    bcrypt.hashSync('PmWallet-Pw1', 10),
    'teacher',
    '商城口径测试教师',
    now,
  );

  db.prepare('DELETE FROM classes WHERE id = ?').run(CLASS_ID);
  db.prepare('INSERT INTO classes (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
    CLASS_ID,
    '商城口径测试班',
    TEACHER_ID,
    now,
  );

  db.prepare('DELETE FROM class_students WHERE class_id = ? AND student_id = ?').run(CLASS_ID, STUDENT_ID);
  db.prepare('INSERT INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
    CLASS_ID,
    STUDENT_ID,
    now,
  );
  db.prepare('DELETE FROM student_point_logs WHERE student_id = ?').run(STUDENT_ID);
  db.prepare('DELETE FROM credit_awards WHERE student_id = ?').run(STUDENT_ID);

  const app = express();
  app.use(express.json());
  const noopLimiter = (_req: Request, _res: Response, next: NextFunction) => next();
  registerRosterRoutes({ app, io: undefined, loginLimiter: noopLimiter } as unknown as Parameters<
    typeof registerRosterRoutes
  >[0]);
  registerGradingRoutes({ app } as unknown as Parameters<typeof registerGradingRoutes>[0]);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entrance: 'teacher', username: TEACHER_NAME, password: 'PmWallet-Pw1' }),
  });
  expect(login.status).toBe(200);
  teacherToken = (login.headers.get('set-cookie') || '').split(';')[0].split('=')[1];
  expect(teacherToken).toBeTruthy();
});

afterAll(async () => {
  db.prepare('DELETE FROM users WHERE id = ?').run(TEACHER_ID);
  db.prepare('DELETE FROM client_sessions WHERE session_data LIKE ?').run(`%${TEACHER_ID}%`);
  db.prepare('DELETE FROM classes WHERE id = ?').run(CLASS_ID);
  db.prepare('DELETE FROM class_students WHERE class_id = ? AND student_id = ?').run(CLASS_ID, STUDENT_ID);
  db.prepare('DELETE FROM student_point_logs WHERE student_id = ?').run(STUDENT_ID);
  db.prepare('DELETE FROM credit_awards WHERE student_id = ?').run(STUDENT_ID);
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('积分商城 M1：教师显式选商城货币维度', () => {
  it('通过教师发分 HTTP 路径发 reward_credit 后，学生商城余额 > 0', async () => {
    const res = await fetch(`${baseUrl}/api/students/${STUDENT_ID}/points`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `edu_os_token=${teacherToken}` },
      body: JSON.stringify({
        classId: CLASS_ID,
        dimensionId: 'reward_credit',
        deltaPoints: 25,
        reason: '商城口径验证',
        idempotencyKey: 'pm-wallet:e2e:1',
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.balanceAfter).toBe(25);
    expect(body.pointLogId).toBeTruthy();

    // 兑换服务读的是同一维度（默认 reward_credit），与 credits/summary 路由同口径。
    const testDb = db as unknown as Database;
    const redeemSvc = new CreditRedemptionService(testDb, new PointsLedgerService(testDb));
    expect(redeemSvc.getBalance(STUDENT_ID, CLASS_ID)).toBeGreaterThan(0);
  });

  it('重复同一幂等键不再加分，商城余额保持不变', async () => {
    const payload = JSON.stringify({
      classId: CLASS_ID,
      dimensionId: 'reward_credit',
      deltaPoints: 25,
      reason: '商城口径验证',
      idempotencyKey: 'pm-wallet:e2e:1',
    });
    const res = await fetch(`${baseUrl}/api/students/${STUDENT_ID}/points`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `edu_os_token=${teacherToken}` },
      body: payload,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.idempotentHit).toBe(true);

    const testDb = db as unknown as Database;
    const redeemSvc = new CreditRedemptionService(testDb, new PointsLedgerService(testDb));
    expect(redeemSvc.getBalance(STUDENT_ID, CLASS_ID)).toBe(25);
  });
});
