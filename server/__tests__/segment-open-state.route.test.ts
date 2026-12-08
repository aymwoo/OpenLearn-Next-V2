import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { registerClassroomRoutes } from '../routes/classroom.js';
import { ClassroomRuntimeService } from '../services/classroom-runtime-service.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { ensureTestSchema } from './helpers/test-schema.js';

describe('开放状态 API（IL160Z）', () => {
  let server: Server;
  let baseUrl: string;
  const lessonId = 'les-open-state-0001';
  const classId = 'cls-open-state-0001';
  const teacherId = 'usr-open-state-teacher';
  const coTeacherId = 'usr-open-state-co';
  const teacherToken = 'tok-open-state-teacher';
  const coToken = 'tok-open-state-co';
  const db = kernelContainer.db as any;

  const headers = (token: string) => ({ 'Content-Type': 'application/json', Cookie: `edu_os_token=${token}` });
  const request = (path: string, token: string, method = 'GET', body?: Record<string, unknown>) =>
    fetch(`${baseUrl}${path}`, { method, headers: headers(token), body: body ? JSON.stringify(body) : undefined });

  beforeAll(async () => {
    ensureTestSchema();
    const app = express();
    app.use(express.json());
    const io = {
      to: () => ({ emit: () => {} }),
      emit: () => {},
    };
    registerClassroomRoutes({ app, io } as any, new ClassroomRuntimeService(db, io as any));
    await new Promise<void>((resolve) => {
      server = createServer(app).listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const now = Date.now();
    for (const [id, username] of [
      [teacherId, 'open_state_teacher'],
      [coTeacherId, 'open_state_co'],
    ]) {
      db.prepare(
        'INSERT OR REPLACE INTO users (id, username, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(id, username, username, 'hash', 'teacher', now);
    }
    db.prepare(
      'INSERT OR REPLACE INTO lessons (id, title, creator_id, timeline, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      lessonId,
      '开放状态测试课',
      teacherId,
      JSON.stringify([
        { id: 'seg-1', title: '第一环节' },
        { id: 'seg-2', title: '第二环节' },
      ]),
      now,
      now,
    );
    db.prepare(
      'INSERT OR REPLACE INTO classes (id, name, description, class_passcode, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(classId, '开放状态班', '', 'pass-open-state', teacherId, now);
    const sessionData = (userId: string, username: string) =>
      JSON.stringify({ userId, username, name: username, role: 'teacher' });
    for (const [token, id, username] of [
      [teacherToken, teacherId, 'open_state_teacher'],
      [coToken, coTeacherId, 'open_state_co'],
    ]) {
      db.prepare(
        'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
      ).run(token, sessionData(id, username), now, now + 86400000);
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    db.prepare('DELETE FROM classroom_sessions WHERE lesson_id = ?').run(lessonId);
    db.prepare('DELETE FROM client_sessions WHERE id IN (?, ?)').run(teacherToken, coToken);
    db.prepare('DELETE FROM class_students WHERE class_id = ?').run(classId);
    db.prepare('DELETE FROM classes WHERE id = ?').run(classId);
    db.prepare('DELETE FROM lessons WHERE id = ?').run(lessonId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(teacherId, coTeacherId);
  });

  it('默认状态为空，所有环节继承 follow', async () => {
    const res = await request(`/api/classroom/sessions/${lessonId}/open-state`, teacherToken);
    expect(res.status).toBe(200);
    expect((await res.json()).openState).toEqual({ segments: {}, activities: {} });
  });

  it('单项写入后可读回，reset 清空恢复默认', async () => {
    const setRes = await request(`/api/classroom/sessions/${lessonId}/open-state`, teacherToken, 'POST', {
      kind: 'segment',
      id: 'seg-1',
      state: 'closed',
    });
    expect(setRes.status).toBe(200);
    expect((await setRes.json()).openState.segments['seg-1']).toBe('closed');

    const readRes = await request(`/api/classroom/sessions/${lessonId}/open-state`, teacherToken);
    expect((await readRes.json()).openState.segments).toEqual({ 'seg-1': 'closed' });

    const resetRes = await request(`/api/classroom/sessions/${lessonId}/open-state/reset`, teacherToken, 'POST', {});
    expect(resetRes.status).toBe(200);
    expect((await resetRes.json()).openState).toEqual({ segments: {}, activities: {} });
  });

  it('bulk 一次写入多个条目，未知 id 与非法 state 返回 400', async () => {
    const bulkRes = await request(`/api/classroom/sessions/${lessonId}/open-state/bulk`, teacherToken, 'POST', {
      entries: [
        { kind: 'segment', id: 'seg-1', state: 'open' },
        { kind: 'segment', id: 'seg-2', state: 'closed' },
      ],
    });
    expect(bulkRes.status).toBe(200);
    const body = await bulkRes.json();
    expect(body.openState.segments).toEqual({ 'seg-1': 'open', 'seg-2': 'closed' });

    const badId = await request(`/api/classroom/sessions/${lessonId}/open-state`, teacherToken, 'POST', {
      kind: 'segment',
      id: 'seg-not-exist',
      state: 'open',
    });
    expect(badId.status).toBe(400);
    const badState = await request(`/api/classroom/sessions/${lessonId}/open-state`, teacherToken, 'POST', {
      kind: 'segment',
      id: 'seg-1',
      state: 'invalid',
    });
    expect(badState.status).toBe(400);
    await request(`/api/classroom/sessions/${lessonId}/open-state/reset`, teacherToken, 'POST', {});
  });

  it('仅主讲教师可调整开放状态', async () => {
    const res = await request(`/api/classroom/sessions/${lessonId}/open-state`, coToken, 'POST', {
      kind: 'segment',
      id: 'seg-1',
      state: 'closed',
    });
    expect(res.status).toBe(403);
  });
});
