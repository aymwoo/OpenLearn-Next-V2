/* eslint-disable @typescript-eslint/no-explicit-any -- 运行时策略夹具按动态 JSON 构造，字段由 answerChannel 契约校验 */
/**
 * @vitest-environment node
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { registerRuntimePolicyRoutes } from '../routes/runtime-policies.js';
import { registerPluginsRoutes } from '../routes/plugins.js';
import { registerBridgeRoutes } from '../routes/bridge.js';
import { injectLmsSdk } from '../routes/shared.js';
import { BRIDGE_SDK_CODE } from '../utils/bridge-sdk.js';
import { ensureTestSchema } from './helpers/test-schema.js';
import { setAuditSinkForTests, type AuditRecord } from '../../packages/core/observability/audit-log.js';
import {
  RuntimePolicyError,
  normalizeHttpAccessLogIgnoreInput,
  normalizeHttpSlowMs,
  resolveAllowUnsignedPolicy,
  resolveHookTelemetryPolicy,
  resolveHttpAccessLogPolicy,
  resolveRuntimePolicies,
  setRuntimePolicies,
  type RuntimePolicyDbLike,
  type StoredRuntimePolicyRow,
} from '../services/runtime-policies.js';

function memoryPolicyDb(initial: StoredRuntimePolicyRow = {}): RuntimePolicyDbLike & { store: StoredRuntimePolicyRow } {
  const store: StoredRuntimePolicyRow = { ...initial };
  return {
    store,
    prepare(sql: string) {
      return {
        get() {
          return { ...store };
        },
        run(_id: unknown, value: unknown) {
          const matched = sql.match(/INSERT INTO site_settings \(id, (\w+)\)/);
          if (!matched) throw new Error(`unexpected sql: ${sql}`);
          const column = matched[1] as keyof StoredRuntimePolicyRow;
          (store as Record<string, unknown>)[column] = value as never;
        },
      };
    },
  };
}

const ENV_KEYS = [
  'BRIDGE_HOOK_TELEMETRY',
  'HTTP_ACCESS_LOG',
  'HTTP_ACCESS_LOG_IGNORE',
  'HTTP_SLOW_MS',
  'OPENLEARN_ALLOW_UNSIGNED',
  'LOG_LEVEL',
  'OPENLEARN_COMMUNITY_INSTALL',
] as const;

function clearEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

function clearStoredPolicies(): void {
  try {
    kernelContainer.db
      .prepare(
        `UPDATE site_settings
         SET bridge_hook_telemetry = NULL,
             http_access_log_mode = NULL,
             http_access_log_ignore = NULL,
             http_slow_ms = NULL,
             allow_unsigned_plugins = NULL,
             mode_packs_enabled = NULL,
             mode_pack_show_xuean_tab = NULL,
             community_install_enabled = NULL
         WHERE id = ?`,
      )
      .run('global');
  } catch {
    /* 列尚未建立时由 ensureTestSchema 再处理 */
  }
}

describe('runtime policy resolvers', () => {
  afterEach(() => {
    clearEnv();
  });

  it('默认：遥测开启、访问日志 errors、未签名默认放行、Mode Pack 关闭', () => {
    const snapshot = resolveRuntimePolicies(memoryPolicyDb());
    expect(snapshot.hookTelemetry).toMatchObject({
      enabled: true,
      storedValue: null,
      configSource: 'default',
    });
    expect(snapshot.httpAccessLog).toMatchObject({
      mode: 'errors',
      storedMode: null,
      modeSource: 'default',
      ignorePrefixes: [],
      slowMs: 1000,
      slowSource: 'default',
    });
    expect(snapshot.allowUnsigned).toMatchObject({
      allowByDefault: true,
      storedValue: null,
      configSource: 'default',
    });
    expect(snapshot.modePacks).toMatchObject({
      enabled: false,
      storedValue: null,
      configSource: 'default',
      showXueanTab: false,
      showXueanTabSource: 'default',
    });
  });

  it('答题通道默认全关；写入后按来源生效；坏 JSON 回落默认', () => {
    const defaults = resolveRuntimePolicies(memoryPolicyDb());
    expect(defaults.answerChannel).toMatchObject({
      mode: 'off',
      read: 'legacy',
      events: 'legacy',
      plugins: false,
      storedValue: null,
      configSource: 'default',
    });
    expect(defaults.answerChannel.sources.poll).toEqual({ write: 'legacy', read: 'legacy', sampleRate: 1 });

    const shadow = resolveRuntimePolicies(
      memoryPolicyDb({
        answer_channel_json: JSON.stringify({
          mode: 'shadow',
          sources: { poll: { write: 'shadow', sampleRate: 0.5 } },
        }),
      }),
    );
    expect(shadow.answerChannel).toMatchObject({ mode: 'shadow', configSource: 'database' });
    expect(shadow.answerChannel.sources.poll).toMatchObject({ write: 'shadow', sampleRate: 0.5 });
    expect(shadow.answerChannel.sources.exit_ticket.write).toBe('legacy');

    const broken = resolveRuntimePolicies(memoryPolicyDb({ answer_channel_json: '{"mode":"shadow",' }));
    expect(broken.answerChannel).toMatchObject({ mode: 'off', configSource: 'default', storedValue: null });
  });

  it('环境变量与 LOG_LEVEL 不再改变功能开关', () => {
    process.env.BRIDGE_HOOK_TELEMETRY = 'off';
    process.env.HTTP_ACCESS_LOG = 'all';
    process.env.HTTP_ACCESS_LOG_IGNORE = '/api/vfs,/health';
    process.env.HTTP_SLOW_MS = '2500';
    process.env.OPENLEARN_ALLOW_UNSIGNED = '0';
    process.env.LOG_LEVEL = 'debug';
    const snapshot = resolveRuntimePolicies(memoryPolicyDb());
    expect(snapshot.hookTelemetry).toMatchObject({ enabled: true, configSource: 'default' });
    expect(snapshot.httpAccessLog).toMatchObject({
      mode: 'errors',
      modeSource: 'default',
      ignorePrefixes: [],
      ignoreSource: 'default',
      slowMs: 1000,
      slowSource: 'default',
    });
    expect(snapshot.allowUnsigned).toMatchObject({ allowByDefault: true, configSource: 'default' });
    expect(snapshot.modePacks.enabled).toBe(false);
  });

  it('显式存储值（含显式关闭）是唯一来源', () => {
    const db = memoryPolicyDb({
      bridge_hook_telemetry: 0,
      http_access_log_mode: 'off',
      http_access_log_ignore: '/metrics',
      http_slow_ms: 200,
      allow_unsigned_plugins: 1,
      mode_packs_enabled: 1,
      mode_pack_show_xuean_tab: 1,
    });
    process.env.BRIDGE_HOOK_TELEMETRY = 'on';
    process.env.HTTP_ACCESS_LOG = 'all';
    process.env.OPENLEARN_ALLOW_UNSIGNED = '0';
    const snapshot = resolveRuntimePolicies(db);
    expect(snapshot.hookTelemetry).toMatchObject({ enabled: false, storedValue: false, configSource: 'database' });
    expect(snapshot.httpAccessLog).toMatchObject({ mode: 'off', modeSource: 'database', slowMs: 200 });
    expect(snapshot.allowUnsigned).toMatchObject({ allowByDefault: true, storedValue: true, configSource: 'database' });
    expect(snapshot.modePacks).toMatchObject({ enabled: true, showXueanTab: true, configSource: 'database' });
  });

  it('列缺失时当作未配置并使用历史默认', () => {
    const missing: RuntimePolicyDbLike = {
      prepare() {
        throw new Error('no such column: bridge_hook_telemetry');
      },
    };
    process.env.BRIDGE_HOOK_TELEMETRY = 'off';
    const policy = resolveHookTelemetryPolicy(missing);
    expect(policy).toMatchObject({ enabled: true, storedValue: null, configSource: 'default' });
  });

  it('持久化后再次读取仍是显式值；清除后恢复历史默认', () => {
    const db = memoryPolicyDb();
    process.env.BRIDGE_HOOK_TELEMETRY = 'off';
    process.env.OPENLEARN_ALLOW_UNSIGNED = '0';
    process.env.HTTP_ACCESS_LOG = 'all';
    setRuntimePolicies(db, {
      hookTelemetryEnabled: true,
      allowUnsignedByDefault: true,
      httpAccessLogMode: 'errors',
      modePacksEnabled: true,
    });
    expect(resolveRuntimePolicies(db).hookTelemetry).toMatchObject({
      enabled: true,
      configSource: 'database',
    });
    expect(resolveAllowUnsignedPolicy(db).allowByDefault).toBe(true);
    expect(resolveHttpAccessLogPolicy(db).mode).toBe('errors');
    expect(resolveRuntimePolicies(db).modePacks.enabled).toBe(true);

    setRuntimePolicies(db, {
      hookTelemetryEnabled: null,
      allowUnsignedByDefault: null,
      httpAccessLogMode: null,
      modePacksEnabled: null,
    });
    const restored = resolveRuntimePolicies(db);
    expect(restored.hookTelemetry).toMatchObject({ enabled: true, storedValue: null, configSource: 'default' });
    expect(restored.allowUnsigned).toMatchObject({ allowByDefault: true, storedValue: null, configSource: 'default' });
    expect(restored.httpAccessLog).toMatchObject({ mode: 'errors', storedMode: null, modeSource: 'default' });
    expect(restored.modePacks).toMatchObject({ enabled: false, storedValue: null, configSource: 'default' });
  });

  it('拒绝非法忽略前缀与慢请求阈值', () => {
    expect(() => normalizeHttpAccessLogIgnoreInput('https://evil.example/')).toThrow(RuntimePolicyError);
    expect(() => normalizeHttpAccessLogIgnoreInput('/ok?q=1')).toThrow(RuntimePolicyError);
    expect(() => normalizeHttpSlowMs(10)).toThrow(RuntimePolicyError);
    expect(() => normalizeHttpSlowMs(120000)).toThrow(RuntimePolicyError);
    expect(normalizeHttpAccessLogIgnoreInput(' /api/vfs , /health ')).toBe('/api/vfs,/health');
    expect(normalizeHttpSlowMs(50)).toBe(50);
  });
});

describe('runtime policy routes and execution gates', () => {
  let server: Server;
  let baseUrl: string;
  let audits: AuditRecord[] = [];
  const adminId = 'usr-runtime-admin';
  const teacherId = 'usr-runtime-teacher';
  const adminToken = 'tok-runtime-admin';
  const teacherToken = 'tok-runtime-teacher';
  const cookie = (token: string) => ({ Cookie: `edu_os_token=${token}` });

  beforeAll(async () => {
    ensureTestSchema();
    clearEnv();
    clearStoredPolicies();
    const now = Date.now();
    kernelContainer.db
      .prepare(
        'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(adminId, 'runtime_admin', 'placeholder', 'administrator', '运行时管理员', now);
    kernelContainer.db
      .prepare(
        'INSERT OR REPLACE INTO users (id, username, password_hash, role, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(teacherId, 'runtime_teacher', 'placeholder', 'teacher', '运行时教师', now);
    const expiresAt = now + 60 * 60 * 1000;
    const insertSession = kernelContainer.db.prepare(
      'INSERT OR REPLACE INTO client_sessions (id, session_data, updated_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    insertSession.run(
      adminToken,
      JSON.stringify({ userId: adminId, role: 'administrator', username: 'runtime_admin' }),
      now,
      expiresAt,
    );
    insertSession.run(
      teacherToken,
      JSON.stringify({ userId: teacherId, role: 'teacher', username: 'runtime_teacher' }),
      now,
      expiresAt,
    );

    const app = express();
    app.use(express.json());
    registerRuntimePolicyRoutes({ app, io: { emit: () => {} } } as any);
    registerPluginsRoutes({ app, io: { emit: () => {} } } as any);
    registerBridgeRoutes({ app, io: { emit: () => {} } } as any);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    clearEnv();
    clearStoredPolicies();
    audits = [];
    setAuditSinkForTests(null);
  });

  afterAll(async () => {
    clearEnv();
    clearStoredPolicies();
    setAuditSinkForTests(null);
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('未登录不能读管理接口或精简遥测接口', async () => {
    const admin = await fetch(`${baseUrl}/api/admin/runtime-policies`);
    expect(admin.status).toBe(401);
    const lite = await fetch(`${baseUrl}/api/bridge/hook-telemetry`);
    expect(lite.status).toBe(401);
  });

  it('教师不能读或写管理策略，且 403 响应不泄露保留环境变量清单', async () => {
    const getRes = await fetch(`${baseUrl}/api/admin/runtime-policies`, { headers: cookie(teacherToken) });
    expect(getRes.status).toBe(403);
    const getText = await getRes.text();
    expect(getText).not.toContain('ENCRYPTION_KEY');
    expect(getText).not.toContain('reservedEnvBoundaries');
    expect(getText).not.toContain('TRUSTED_PUBKEYS');

    const putRes = await fetch(`${baseUrl}/api/admin/runtime-policies`, {
      method: 'PUT',
      headers: { ...cookie(teacherToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ hookTelemetryEnabled: false }),
    });
    expect(putRes.status).toBe(403);
  });

  it('教师可读精简遥测开关，且仅返回 enabled', async () => {
    const res = await fetch(`${baseUrl}/api/bridge/hook-telemetry`, { headers: cookie(teacherToken) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ enabled: true });
  });

  it('管理员可读写策略，清除后恢复历史默认，审计不含密钥', async () => {
    setAuditSinkForTests((row) => audits.push(row));
    process.env.BRIDGE_HOOK_TELEMETRY = 'off';
    process.env.OPENLEARN_ALLOW_UNSIGNED = '0';
    const initial = await fetch(`${baseUrl}/api/admin/runtime-policies`, { headers: cookie(adminToken) });
    expect(initial.status).toBe(200);
    const initialBody = (await initial.json()) as any;
    expect(initialBody.policies.hookTelemetry.enabled).toBe(true);
    expect(initialBody.policies.hookTelemetry.configSource).toBe('default');
    expect(initialBody.policies.modePacks.enabled).toBe(false);
    expect(initialBody.policies.communityInstall.enabled).toBe(true);
    expect(
      initialBody.retiredFeatureEnv.some((item: { key: string }) => item.key.includes('OPENLEARN_ALLOW_UNSIGNED')),
    ).toBe(true);
    expect(initialBody.reservedEnvBoundaries.some((item: { key: string }) => item.key.includes('ENCRYPTION_KEY'))).toBe(
      true,
    );
    expect(JSON.stringify(initialBody)).not.toMatch(/BEGIN (PRIVATE|RSA) KEY/);

    const putRes = await fetch(`${baseUrl}/api/admin/runtime-policies`, {
      method: 'PUT',
      headers: { ...cookie(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ hookTelemetryEnabled: true, httpAccessLogMode: 'off', allowUnsignedByDefault: false }),
    });
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as any;
    expect(putBody.policies.hookTelemetry).toMatchObject({ enabled: true, configSource: 'database' });
    expect(putBody.policies.httpAccessLog.mode).toBe('off');
    expect(putBody.policies.allowUnsigned.allowByDefault).toBe(false);
    expect(audits.some((row) => row.event === 'runtime_policy.updated')).toBe(true);
    expect(JSON.stringify(audits)).not.toMatch(/BEGIN (PRIVATE|RSA) KEY/);
    expect(JSON.stringify(audits)).not.toContain('OPENLEARN_ADMIN_PASSWORD');

    const lite = await fetch(`${baseUrl}/api/bridge/hook-telemetry`, { headers: cookie(teacherToken) });
    expect(await lite.json()).toEqual({ enabled: true });

    const clearRes = await fetch(`${baseUrl}/api/admin/runtime-policies`, {
      method: 'PUT',
      headers: { ...cookie(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ hookTelemetryEnabled: null, httpAccessLogMode: null, allowUnsignedByDefault: null }),
    });
    expect(clearRes.status).toBe(200);
    const cleared = (await clearRes.json()) as any;
    expect(cleared.policies.hookTelemetry).toMatchObject({ enabled: true, storedValue: null, configSource: 'default' });
    expect(cleared.policies.allowUnsigned).toMatchObject({
      allowByDefault: true,
      storedValue: null,
      configSource: 'default',
    });
    expect(cleared.policies.httpAccessLog.mode).toBe('errors');
  });

  it('公开功能开关只返回 Mode Pack 生效值，环境变量不能打开它', async () => {
    process.env.VITE_OPENLEARN_MODE_PACKS = '1';
    const off = await fetch(`${baseUrl}/api/feature-flags`);
    expect(off.status).toBe(200);
    const offBody = (await off.json()) as any;
    expect(offBody).toMatchObject({ modePacksEnabled: false, modePackShowXueanTab: false });
    // 阶段 2：统一答题通道默认全关，公开端点只回生效值（不含 storedValue/configSource）
    expect(offBody.answerChannel).toMatchObject({ mode: 'off', read: 'legacy', events: 'legacy', plugins: false });
    expect(offBody.answerChannel.sources.poll).toEqual({ write: 'legacy', read: 'legacy', sampleRate: 1 });

    setRuntimePolicies(kernelContainer.db, { modePacksEnabled: true, modePackShowXueanTab: true });
    const on = await fetch(`${baseUrl}/api/feature-flags`);
    const onBody = (await on.json()) as any;
    expect(onBody).toMatchObject({ modePacksEnabled: true, modePackShowXueanTab: true });
    expect(onBody.answerChannel).toMatchObject({ mode: 'off', plugins: false });
    setRuntimePolicies(kernelContainer.db, { modePacksEnabled: null, modePackShowXueanTab: null });
    delete process.env.VITE_OPENLEARN_MODE_PACKS;
  });

  it('公开站点设置不泄露运行时策略', async () => {
    const res = await fetch(`${baseUrl}/api/site-settings`);
    expect(res.status).toBe(200);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain('allowUnsigned');
    expect(body).not.toContain('hookTelemetry');
    expect(body).not.toContain('httpAccessLog');
    expect(body).not.toContain('ENCRYPTION_KEY');
    expect(body).not.toContain('reservedEnvBoundaries');
  });

  it('injectLmsSdk 与 /bridge.js 读取设置，环境变量 off 不能关闭遥测', async () => {
    process.env.BRIDGE_HOOK_TELEMETRY = 'off';
    const req: any = { headers: {}, protocol: 'http', get: () => '127.0.0.1' };
    const cw = { id: 'cw-runtime', name: 'runtime', uuid: 'runtime-uuid' };
    const htmlEnv = injectLmsSdk('<html><head></head><body></body></html>', req, cw);
    expect(htmlEnv).toContain('window.__LMS_HOOK_TELEMETRY__ = true');

    setRuntimePolicies(kernelContainer.db, { hookTelemetryEnabled: false });
    const htmlOff = injectLmsSdk('<html><head></head><body></body></html>', req, cw);
    expect(htmlOff).toContain('window.__LMS_HOOK_TELEMETRY__ = false');

    setRuntimePolicies(kernelContainer.db, { hookTelemetryEnabled: true });
    const htmlDb = injectLmsSdk('<html><head></head><body></body></html>', req, cw);
    expect(htmlDb).toContain('window.__LMS_HOOK_TELEMETRY__ = true');

    const res = await fetch(`${baseUrl}/bridge.js`);
    expect(res.status).toBe(200);
    const js = await res.text();
    expect(js).toContain('window.__LMS_HOOK_TELEMETRY__ = true');
    expect(js).toContain('hook-telemetry:changed');
  });

  it('SDK 可接收 hook-telemetry:changed 且全部 HOOK 仍受门控', () => {
    expect(BRIDGE_SDK_CODE).toContain('hook-telemetry:changed');
    expect(BRIDGE_SDK_CODE).toContain('function __hookAllowed()');
  });

  it('非法 PUT 返回 400 且不写入', async () => {
    const res = await fetch(`${baseUrl}/api/admin/runtime-policies`, {
      method: 'PUT',
      headers: { ...cookie(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ httpAccessLogIgnore: 'https://evil.example/' }),
    });
    expect(res.status).toBe(400);
    const snap = resolveHttpAccessLogPolicy(kernelContainer.db);
    expect(snap.storedIgnore).toBeNull();
  });

  it('管理员可下发 answerChannel；未知来源被拒绝且不写入', async () => {
    const ok = await fetch(`${baseUrl}/api/admin/runtime-policies`, {
      method: 'PUT',
      headers: { ...cookie(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answerChannel: { mode: 'shadow', sources: { poll: { write: 'shadow' }, exit_ticket: { write: 'shadow' } } },
      }),
    });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as any;
    expect(okBody.policies.answerChannel).toMatchObject({
      mode: 'shadow',
      configSource: 'database',
      storedValue: { mode: 'shadow' },
    });
    expect(okBody.policies.answerChannel.sources.poll).toEqual({ write: 'shadow', read: 'legacy', sampleRate: 1 });

    const bad = await fetch(`${baseUrl}/api/admin/runtime-policies`, {
      method: 'PUT',
      headers: { ...cookie(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ answerChannel: { sources: { poll_typo: { write: 'shadow' } } } }),
    });
    expect(bad.status).toBe(400);
    expect(resolveRuntimePolicies(kernelContainer.db).answerChannel.mode).toBe('shadow');

    const cleared = await fetch(`${baseUrl}/api/admin/runtime-policies`, {
      method: 'PUT',
      headers: { ...cookie(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ answerChannel: null }),
    });
    expect(cleared.status).toBe(200);
    expect(resolveRuntimePolicies(kernelContainer.db).answerChannel).toMatchObject({
      mode: 'off',
      storedValue: null,
      configSource: 'default',
    });
  });
});
