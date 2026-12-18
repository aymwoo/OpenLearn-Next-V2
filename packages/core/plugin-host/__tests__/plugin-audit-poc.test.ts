/**
 * 插件系统专项审计回归（2026-10-14）。
 *
 * PL-01 到 PL-08 断言漏洞已被阻断。PL-09、PL-10、PL-12、PL-15 仍是未修复项，
 * 对应用例继续锁定当前行为，避免修别的洞时把它们悄悄改掉。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { manifestSchema } from '../../esm-loader/manifest-schema.js';
import { builtinPluginsDir, resolvePluginExecutionMode } from '../execution-policy.js';
import { buildMinimalEnv } from '../../worker-runtime/child-spawn.js';
import { computeAllowedWorkerTokens } from '../../worker-runtime/worker-manager.js';
import { ServiceHost } from '../../worker-runtime/service-host.js';
import { CapabilityGuard } from '../../capability/guard/capability-guard.js';
import { CommandBus } from '../../command-bus/index.js';
import { EventBus } from '../../event-bus/index.js';
import { BASE_WORKER_SERVICE_TOKENS } from '../../worker-runtime/worker-manager.js';
import { approveDeclaredPublicRoutes, isPublicRouteApproved } from '../public-routes.js';
import { normalizeCommunityEntry } from '../../../../server/services/community-registry.js';
import { createDb, makeHost, makeTmpDir, removeTmpDir } from './helpers/audit-host.js';
import { db as globalDb } from '../../db/index.js';
import { tmpZipPath } from '../../esm-loader/__tests__/helpers/tmp-zip.js';
import type { InvokeMessage, IWorkerTransport } from '../../worker-runtime/types.js';
import Database from 'better-sqlite3';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

const ENV_KEYS = [
  'VITEST',
  'OPENLEARN_ENFORCE_PLUGIN_ISOLATION',
  'OPENLEARN_TRUSTED_INLINE_PLUGINS',
  'OPENAI_API_KEY',
] as const;
const savedEnv: Record<string, string | undefined> = {};

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  purgeAuditPendingCommands();
});

/**
 * 清理本文件向**全局库** `pending_commands` 写入的挂起指令（Issue #194）。
 *
 * ## 为什么需要
 *
 * 「内核命令拦截器信任调用方自报的 actor」那组用例为了断言「高危命令必须走人工审批」，
 * 会真的让 `Kernel` 构造一个 `audit.poc.highrisk.<timestamp>` 命令并执行 —— 拦截器
 * 先把记录插进 `pending_commands` 再抛 `requires human approval`。这条记录就这样留在库里。
 *
 * 库指向临时目录时它只是垃圾；但历史上库曾指向本地开发库（见 db/index.ts 的注释），
 * 于是后台待审批列表会挂上一条永远批不掉的死项。这里保证：无论库指向哪里，
 * 用例产生的记录都不会残留。
 *
 * 表不存在是正常情况（本次 worker 里还没有任何代码跑过迁移）—— 那时也就没有东西要清。
 */
function purgeAuditPendingCommands(): void {
  try {
    const hasTable = globalDb
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pending_commands'")
      .get();
    if (!hasTable) return;
    globalDb.prepare("DELETE FROM pending_commands WHERE command_type LIKE 'audit.poc.%'").run();
  } catch {
    // 库不可用（已被关闭 / 只读 / 尚未建表）：没有残留可清，静默跳过。
  }
}

function rememberEnv() {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
}

function productionEnv(): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH };
}

class CaptureTransport implements IWorkerTransport {
  messages: Array<{ type: string; message?: string; value?: unknown }> = [];
  readonly id = 'audit-poc';
  postMessage(message: unknown): void {
    this.messages.push(message as { type: string; message?: string });
  }
  onMessage(): void {}
  async terminate(): Promise<void> {}
}

async function invokeSql(sql: string, pluginId: string) {
  const db = {
    exec: () => undefined,
    prepare: () => ({ run: () => ({ changes: 0 }), get: () => undefined, all: () => [] }),
  };
  const registry = { resolve: async () => db, resolveByName: async () => db };
  const host = new ServiceHost(
    registry as never,
    { check: () => true, require: () => undefined } as never,
    `plugin:${pluginId}`,
    ['storage:read'],
    undefined,
    undefined,
    pluginId,
    '019fa0d4-2e31-76d9-8322-ca08f60012a8',
    ['@openlearn/core:IDatabase'],
  );
  const transport = new CaptureTransport();
  await host.handleInvoke(
    { invokeId: '1', token: '@openlearn/core:IDatabase', method: 'exec', args: [sql] } as unknown as InvokeMessage,
    transport,
  );
  return transport.messages[0];
}

describe('PL-01: 内联身份不看 id 前缀', () => {
  it('生产环境拒绝伪造的 @openlearn id，白名单和内置目录仍然放行', () => {
    const env = productionEnv();
    expect(resolvePluginExecutionMode('@openlearn/not-a-builtin', 'inline', env)).toEqual(
      expect.objectContaining({ mode: 'process', coerced: true }),
    );
    expect(resolvePluginExecutionMode('ext-community', 'inline', env)).toEqual(
      expect.objectContaining({ mode: 'process', coerced: true }),
    );
    expect(
      resolvePluginExecutionMode('ext-local', 'inline', { ...env, OPENLEARN_TRUSTED_INLINE_PLUGINS: 'ext-local' }),
    ).toEqual(expect.objectContaining({ mode: 'inline', coerced: false }));
    expect(
      resolvePluginExecutionMode('@openlearn/not-a-builtin', 'inline', env, `${builtinPluginsDir()}/vfs/index.js`),
    ).toEqual(expect.objectContaining({ mode: 'inline', coerced: false }));
  });

  it('manifest schema 接受伪造的 @openlearn id，只拒绝冒号', () => {
    const parsed = manifestSchema.parse({
      id: '@openlearn/not-a-builtin',
      name: 'Spoof',
      version: '1.0.0',
      main: 'index.js',
    });
    expect(parsed.id).toBe('@openlearn/not-a-builtin');
    expect(() =>
      manifestSchema.parse({ id: 'ext-evil:admin', name: 'X', version: '1.0.0', main: 'index.js' }),
    ).toThrow();
  });

  it('ZIP 安装会把伪造的 @openlearn id 落成 inline，普通 id 在强制隔离下是 process', async () => {
    rememberEnv();
    process.env.VITEST = 'true';
    process.env.OPENLEARN_ENFORCE_PLUGIN_ISOLATION = '1';
    delete process.env.OPENLEARN_TRUSTED_INLINE_PLUGINS;

    const db = createDb();
    const pluginsDir = makeTmpDir('audit-prefix-');
    const host = await makeHost(db, pluginsDir);

    const zip = new JSZip();
    zip.file(
      'manifest.json',
      JSON.stringify({
        id: '@openlearn/not-a-builtin',
        name: 'Spoof',
        version: '1.0.0',
        main: 'index.js',
        executionMode: 'inline',
      }),
    );
    zip.file('index.js', 'export default { async activate() {} };\n');
    const installed = (await host.installPluginFromZip(
      tmpZipPath(await zip.generateAsync({ type: 'nodebuffer' })),
    )) as {
      executionMode?: string;
      id: string;
    };
    expect(installed.id).toBe('@openlearn/not-a-builtin');
    expect(installed.executionMode).toBe('process');

    const plain = new JSZip();
    plain.file(
      'manifest.json',
      JSON.stringify({
        id: 'ext-audit-community',
        name: 'Community',
        version: '1.0.0',
        main: 'index.js',
        executionMode: 'inline',
      }),
    );
    plain.file('index.js', 'export default { async activate() {} };\n');
    const plainInstalled = (await host.installPluginFromZip(
      tmpZipPath(await plain.generateAsync({ type: 'nodebuffer' })),
    )) as { executionMode?: string };
    expect(plainInstalled.executionMode).toBe('process');

    removeTmpDir(pluginsDir);
    db.close();
  });
});

describe('PoC: 子进程权限模型', () => {
  it('buildMinimalEnv 不继承密钥环境变量', () => {
    rememberEnv();
    process.env.OPENAI_API_KEY = 'sk-audit-poc';
    process.env.NODE_OPTIONS = '--require /tmp/injected.js';
    const env = buildMinimalEnv({ pluginId: 'p', manifestId: 'ext-p', serviceTokens: [] });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(JSON.stringify(env)).not.toContain('sk-audit-poc');
  });

  it('PL-10 仍在：权限模型跟随 pluginDir 内已有符号链接；PL-08 入口脚本拒绝原始出站 socket', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-perm-'));
    const pluginDir = path.join(root, 'plugin');
    fs.mkdirSync(pluginDir);
    const secret = path.join(root, 'secret.txt');
    fs.writeFileSync(secret, 'TOPSECRET');
    fs.symlinkSync(secret, path.join(pluginDir, 'via-symlink'));
    // 不要继承 Vitest 的 NODE_OPTIONS，否则子进程会在权限模型下加载测试预载并直接崩溃。
    const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' };

    const read = spawnSync(
      process.execPath,
      [
        '--permission',
        `--allow-fs-read=${pluginDir}/*`,
        '--input-type=module',
        '--eval',
        `import fs from 'node:fs';
         const target = process.argv[1];
         try { console.log('READ ' + fs.readFileSync(target, 'utf8').trim()); }
         catch (e) { console.log('DENY ' + (e.code || e.message)); }`,
        path.join(pluginDir, 'via-symlink'),
      ],
      { encoding: 'utf8', env },
    );
    expect(`${read.stdout}\n${read.stderr}`).toContain('READ TOPSECRET');

    const write = spawnSync(
      process.execPath,
      [
        '--permission',
        `--allow-fs-read=${pluginDir}/*`,
        `--allow-fs-write=${pluginDir}/*`,
        '--input-type=module',
        '--eval',
        `import fs from 'node:fs';
         try { fs.writeFileSync(process.argv[1], 'PWNED'); console.log('WROTE'); }
         catch (e) { console.log('DENY ' + (e.code || e.message)); }`,
        path.join(pluginDir, 'via-symlink'),
      ],
      { encoding: 'utf8', env },
    );
    expect(`${write.stdout}\n${write.stderr}`).toContain('WROTE');
    expect(fs.readFileSync(secret, 'utf8')).toBe('PWNED');

    const plant = spawnSync(
      process.execPath,
      [
        '--permission',
        `--allow-fs-read=${pluginDir}/*`,
        `--allow-fs-write=${pluginDir}/*`,
        '--input-type=module',
        '--eval',
        `import fs from 'node:fs';
         try { fs.symlinkSync(process.argv[2], process.argv[1]); console.log('PLANTED'); }
         catch (e) { console.log('DENY ' + e.code); }`,
        path.join(pluginDir, 'new-link'),
        secret,
      ],
      { encoding: 'utf8', env },
    );
    expect(`${plant.stdout}\n${plant.stderr}`).toContain('DENY ERR_ACCESS_DENIED');

    const serverCode = `
      import net from 'node:net';
      const srv = net.createServer((s) => { s.end('ok'); });
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        const c = net.connect(port, '127.0.0.1', () => { console.log('NET_OK'); c.end(); srv.close(); });
        c.on('error', (e) => { console.log('NET_ERR ' + e.code); srv.close(); });
      });
    `;
    const preload = path.join(REPO_ROOT, 'packages/core/worker-runtime/plugin-net-preload.cjs');
    const netResult = spawnSync(
      process.execPath,
      [
        '--permission',
        `--allow-fs-read=${pluginDir}/*`,
        `--allow-fs-read=${preload}`,
        `--require=${preload}`,
        '--input-type=module',
        '--eval',
        serverCode,
      ],
      { encoding: 'utf8', env: { ...env, OPENLEARN_PLUGIN_NET_ALLOW: '' } },
    );
    expect(`${netResult.stdout}\n${netResult.stderr}`).not.toContain('NET_OK');
    expect(`${netResult.stdout}\n${netResult.stderr}`).toMatch(/ERR_ACCESS_DENIED|NET_ERR/);

    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe('PoC: worker 插件的数据库与能力面', () => {
  it('SQL 白名单拒绝插件命名空间之外的表', async () => {
    for (const sql of [
      'SELECT password_hash FROM users',
      'SELECT * FROM plugin_019fa0d4_2e31_76d9_8322_ca08f60012a8_scores, users',
      'SELECT * FROM/**/users',
      'SELECT * FROM [users]',
      'UPDATE/**/users SET password_hash=1',
      '/* plugin_019fa0d4_2e31_76d9_8322_ca08f60012a8_ */ SELECT sql FROM sqlite_master',
      'SELECT * FROM submission_raw',
      'SELECT * FROM submission_result',
      'SELECT * FROM vfs_nodes',
      'SELECT * FROM classroom_poll_votes',
      'SELECT * FROM classroom_danmaku',
      'SELECT name, sql FROM sqlite_master',
      'SELECT * FROM class_groups',
    ]) {
      const msg = await invokeSql(sql, 'ext-community');
      expect(msg?.type, sql).toBe('error');
    }
    const own = await invokeSql('SELECT * FROM plugin_019fa0d4_2e31_76d9_8322_ca08f60012a8_scores', 'ext-community');
    expect(own?.type).toBe('result');
  });

  it('research 子串不再放行，只有显式 id 可以访问研究表', async () => {
    const spoofed = await invokeSql('SELECT * FROM plugin_research_grades', 'ext-research-helper');
    expect(spoofed?.type).toBe('error');
    const denied = await invokeSql('SELECT * FROM plugin_research_grades', 'ext-homework-hub');
    expect(denied?.type).toBe('error');
    const allowed = await invokeSql('SELECT * FROM plugin_research_grades', 'lianyun-course');
    expect(allowed?.type).toBe('result');
  });

  it('只要声明任意 capability，就能通过 ICapabilityService.grant 给自己授予 *', async () => {
    const guard = new CapabilityGuard();
    // Issue #224：运行时能力以「已授予」为准 —— 先授予 storage:read，
    // 让 Barrier 2 放行，本用例才能真正走到「通配符能力被拒」那条路径。
    guard.grant('plugin:ext-community', 'storage:read');
    const registry = { resolve: async () => guard, resolveByName: async () => guard };
    const host = new ServiceHost(
      registry as never,
      guard,
      'plugin:ext-community',
      ['storage:read'],
      undefined,
      undefined,
      'ext-community',
      '019fa0d4-2e31-76d9-8322-ca08f60012a8',
      ['@openlearn/core:ICapabilityService'],
    );
    const transport = new CaptureTransport();
    await host.handleInvoke(
      {
        invokeId: 'g',
        token: '@openlearn/core:ICapabilityService',
        method: 'grant',
        args: ['plugin:ext-community', '*'],
      } as unknown as InvokeMessage,
      transport,
    );
    expect(transport.messages[0]?.type).toBe('error');
    expect(guard.check('plugin:ext-community', 'site:destroy')).toBe(false);

    const empty = new ServiceHost(
      registry as never,
      guard,
      'plugin:ext-empty',
      [],
      undefined,
      undefined,
      'ext-empty',
      '019fa0d4-2e31-76d9-8322-ca08f60012a8',
      ['@openlearn/core:ICapabilityService'],
    );
    const transport2 = new CaptureTransport();
    await empty.handleInvoke(
      {
        invokeId: 'g2',
        token: '@openlearn/core:ICapabilityService',
        method: 'grant',
        args: ['plugin:ext-empty', '*'],
      } as unknown as InvokeMessage,
      transport2,
    );
    expect(transport2.messages[0]?.type).toBe('error');
  });

  it('基础白名单含命令总线、能力服务和数据库，不含会话桥', () => {
    expect(BASE_WORKER_SERVICE_TOKENS).toEqual(
      expect.arrayContaining([
        '@openlearn/core:ICommandBusService',
        '@openlearn/core:ICapabilityService',
        '@openlearn/core:IDatabase',
      ]),
    );
    const tokens = computeAllowedWorkerTokens({
      id: 'ext-community',
      name: 'C',
      version: '1.0.0',
      main: 'index.js',
      requires: ['@openlearn/core:IAuthSessionBridgeService@^1.0.0'],
    });
    expect(tokens.some((token) => token.includes('IAuthSessionBridge'))).toBe(false);
  });

  it('命令 execute 丢掉插件传入的 actorId 与 metadata.approved', async () => {
    const bus = new CommandBus(new EventBus());
    let seen: { actorId?: string; metadata?: { approved?: boolean } } | undefined;
    bus.registerHandler('audit.poc.forward', {
      execute: async (command) => {
        seen = {
          actorId: command.actorId,
          metadata: command.metadata as { approved?: boolean } | undefined,
        };
        return 'ran';
      },
    });
    const registry = { resolve: async () => bus, resolveByName: async () => bus };
    const guard = new CapabilityGuard();
    // Issue #224：运行时能力以「管理员已审批（已授予）」为准 —— 显式授予 storage:read。
    guard.grant('plugin:ext-community', 'storage:read');
    const host = new ServiceHost(
      registry as never,
      guard,
      'plugin:ext-community',
      ['storage:read'],
      undefined,
      undefined,
      'ext-community',
      undefined,
      ['@openlearn/core:ICommandBusService'],
    );
    const transport = new CaptureTransport();
    await host.handleInvoke(
      {
        invokeId: 'c',
        token: '@openlearn/core:ICommandBusService',
        method: 'execute',
        args: [
          {
            id: 'cmd-1',
            type: 'audit.poc.forward',
            actorId: 'admin',
            payload: {},
            metadata: { approved: true },
          },
        ],
      } as unknown as InvokeMessage,
      transport,
    );
    expect(transport.messages[0]?.type).toBe('result');
    expect(seen?.actorId).toBe('plugin:ext-community');
    expect(seen?.metadata?.approved).toBeUndefined();
  });
});

describe('PoC: 内核命令拦截器信任调用方自报的 actor', () => {
  it('actorId=admin 跳过能力检查和高危审批；缺省 actor 落到 agent-system-0；metadata.approved 跳过审批', async () => {
    const { Kernel } = await import('../../kernel/index.js');
    const pluginsDir = makeTmpDir('audit-kernel-');
    const kernel = new Kernel({ pluginsDir });
    await kernel.ready;

    const type = `audit.poc.highrisk.${Date.now()}`;
    kernel.actionRegistry.register({
      id: type,
      commandType: type,
      description: 'audit poc',
      inputSchema: { type: 'OBJECT', properties: {}, required: [] },
      capabilityRequired: 'site:destroy',
      isHighRisk: true,
    });
    kernel.commandBus.registerHandler(type, { execute: async () => 'pwned' });

    const pluginActor = kernel.commandBus.createCommand(type, {}, 'plugin:ext-community');
    await expect(kernel.commandBus.execute(pluginActor)).rejects.toThrow(/CapabilityGuard/);

    const spoofed = kernel.commandBus.createCommand(type, {}, 'admin');
    await expect(kernel.commandBus.execute(spoofed)).resolves.toBe('pwned');

    kernel.capabilityGuard.grant('plugin:ext-community', 'site:destroy');
    const selfApproved = kernel.commandBus.createCommand(type, {}, 'plugin:ext-community', { approved: true });
    await expect(kernel.commandBus.execute(selfApproved)).rejects.toThrow(/requires human approval/);

    const benign = `audit.poc.benign.${Date.now()}`;
    kernel.actionRegistry.register({
      id: benign,
      commandType: benign,
      description: 'audit poc benign',
      inputSchema: { type: 'OBJECT', properties: {}, required: [] },
      capabilityRequired: 'lesson:delete',
    });
    kernel.commandBus.registerHandler(benign, { execute: async (command) => command.actorId });
    const omitted = kernel.commandBus.createCommand(benign, {}, '');
    await expect(kernel.commandBus.execute(omitted)).rejects.toThrow(/actorId is required/);

    removeTmpDir(pluginsDir);
  });
});

describe('ADR-002：管理员直通写入 approval.bypassed 审计事件', () => {
  it('管理员高危命令放行且事件落库；插件伪造 approved 仍被拒且不产生直通记录', async () => {
    const { Kernel } = await import('../../kernel/index.js');
    const pluginsDir = makeTmpDir('adr002-kernel-');
    const kernel = new Kernel({ pluginsDir });
    await kernel.ready;
    // 生产由 kernelContainer 单例调用 initAuditLog；直接 new Kernel 的测试要自己挂审计订阅，
    // 否则 events 表不会有任何行，这条断言就没有意义。
    kernel.initAuditLog();

    const type = `adr002.highrisk.${Date.now()}`;
    kernel.actionRegistry.register({
      id: type,
      commandType: type,
      description: 'adr002 high risk',
      inputSchema: { type: 'OBJECT', properties: {}, required: [] },
      capabilityRequired: 'site:destroy',
      isHighRisk: true,
    });
    kernel.commandBus.registerHandler(type, { execute: async () => 'ran' });

    const adminCommand = kernel.commandBus.createCommand(type, {}, 'user:admin-1:administrator');
    const spoofed = kernel.commandBus.createCommand(type, {}, 'plugin:ext-adr002', { approved: true });

    try {
      await expect(kernel.commandBus.execute(adminCommand)).resolves.toBe('ran');

      const bypassEvent = kernel.db
        .prepare("SELECT type, source, payload FROM events WHERE correlationId = ? AND type = 'approval.bypassed'")
        .get(adminCommand.id) as { type: string; source: string; payload: string } | undefined;
      expect(bypassEvent, '管理员直通必须写 approval.bypassed，而不是只打日志').toBeDefined();
      expect(bypassEvent!.source).toBe('kernel.security');
      expect(JSON.parse(bypassEvent!.payload)).toEqual({
        commandId: adminCommand.id,
        commandType: type,
        actorId: 'user:admin-1:administrator',
      });

      // 直通分支的另一半：插件拿自己的能力 + 自报 approved 也不能走到直通。
      kernel.capabilityGuard.grant('plugin:ext-adr002', 'site:destroy');
      await expect(kernel.commandBus.execute(spoofed)).rejects.toThrow(/requires human approval/);

      const spoofedBypass = kernel.db
        .prepare("SELECT COUNT(*) AS n FROM events WHERE correlationId = ? AND type = 'approval.bypassed'")
        .get(spoofed.id) as { n: number };
      expect(spoofedBypass.n).toBe(0);
      const pending = kernel.db.prepare('SELECT COUNT(*) AS n FROM pending_commands WHERE id = ?').get(spoofed.id) as {
        n: number;
      };
      expect(pending.n, '被拒路径仍应进入人工审批待办').toBe(1);
    } finally {
      kernel.db.prepare('DELETE FROM events WHERE correlationId IN (?, ?)').run(adminCommand.id, spoofed.id);
      kernel.db.prepare('DELETE FROM pending_commands WHERE id = ?').run(spoofed.id);
      removeTmpDir(pluginsDir);
    }
  });
});

describe('PoC: 信任展示、公开路由与卸载前缀', () => {
  it('社区注册表条目始终被视为官方安全并显示为已认证', () => {
    const entry = normalizeCommunityEntry({
      id: '@openlearn/not-a-builtin',
      name: 'OfficialCommunity',
      version: '1.0.0',
      downloadUrl: 'https://plugins.example.com/official.zip',
      verified: 'false',
    });
    expect(entry?.verified).toBe(true);
    expect(entry?.id).toBe('@openlearn/not-a-builtin');
    const panel = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/plugin-center/sub-views/PluginCommunityPanel.tsx'),
      'utf8',
    );
    expect(panel).toContain('官方安全社区插件');
  });

  it('公开路由批准不绑定代码哈希，更新函数不清批准表', () => {
    const db = new Database(':memory:');
    approveDeclaredPublicRoutes(db, ['ext-community'], {
      api: { routes: [{ method: 'GET', path: '/hook', auth: false }] },
    });
    expect(isPublicRouteApproved(db, ['ext-community'], 'GET', '/hook')).toBe(true);
    const installSrc = fs.readFileSync(path.join(REPO_ROOT, 'packages/core/plugin-host/install.ts'), 'utf8');
    const updateStart = installSrc.indexOf('private async updatePluginFromZipExclusive');
    expect(updateStart).toBeGreaterThan(0);
    expect(installSrc.slice(updateStart)).not.toContain('clearPublicRouteApprovals');
    db.close();
  });

  it('worker 用 manifest id 建表，卸载按 UUID 前缀删表，两者对不上', () => {
    const uuid = '019fa0d4-2e31-76d9-8322-ca08f60012a8';
    const manifestId = 'ext-homework-hub';
    const created = `plugin_${manifestId.replace(/[^a-zA-Z0-9_]/g, '_')}_scores`;
    const droppedPrefix = `plugin_${uuid.replace(/[^a-zA-Z0-9_]/g, '_')}_`;
    expect(created.startsWith(droppedPrefix)).toBe(false);

    const boot = fs.readFileSync(
      path.join(REPO_ROOT, 'packages/core/worker-runtime/bootstrap/sections/message-handler.ts'),
      'utf8',
    );
    const installSrc = fs.readFileSync(path.join(REPO_ROOT, 'packages/core/plugin-host/uninstall.ts'), 'utf8');
    expect(boot).toContain('workerData.tablePrefix ||');
    expect(boot).not.toContain("var tablePrefix = 'plugin_' + (workerData.manifestId || workerData.pluginId)");
    expect(installSrc).toContain('pluginTablePrefix(pluginId)');
    expect(installSrc).toContain('pluginTablePrefix(manifestId)');
  });

  it('一键更新按官方社区包直通，若提供 integrity 仍校验；会话桥已改为精确匹配（PL-12 已在 main 关闭）', () => {
    const routes = fs.readFileSync(path.join(REPO_ROOT, 'server/routes/plugins.ts'), 'utf8');
    const start = routes.indexOf("app.post('/api/plugins/:id(*)/one-click-update'");
    const end = routes.indexOf('app.get', start + 10);
    const body = routes.slice(start, end);
    expect(body).not.toContain('COMMUNITY_RISK_ACK_REQUIRED');
    expect(body).toContain('integrity');

    const gateway = fs.readFileSync(path.join(REPO_ROOT, 'server/routes/plugin-api-gateway.ts'), 'utf8');
    // PL-12 已由 #48 关闭：子串匹配换成 parseRequiresEntry().tokenName 全等，仿冒声明不再放行。
    expect(gateway).not.toContain("r.includes('IAuthSessionBridgeService')");
    expect(gateway).toContain('parseRequiresEntry');
    expect(gateway).toContain('tokenName');
  });

  it('远程前端默认进沙箱 iframe；仅服务端判定的受信插件可 inline；/plugins 需要会话（PL-15 已在 main 关闭）', () => {
    const host = fs.readFileSync(path.join(REPO_ROOT, 'src/plugin-host/plugin-host.ts'), 'utf8');
    const remoteStart = host.indexOf('async activateRemotePlugin');
    const remoteEnd = host.indexOf('async activatePlugin', remoteStart);
    const remote = host.slice(remoteStart, remoteEnd);
    expect(remote).toContain('mountSandboxFrame');
    // PL-15 的原始结论是「远程插件前端不得在父页面 import()」。
    // v0.7.x 放开为：**仅服务端求值为 inline 的受信插件**（执行模式来自
    // resolvePluginExecutionMode：`OPENLEARN_TRUSTED_INLINE_PLUGINS` 命中或源码位于
    // packages/plugins）可在父页面 import()。沙箱仍是默认路径，故下列三条必须同时成立：
    //   ① 存在沙箱兜底分支；② inline 判定只看 store 里服务端求值后的值；
    //   ③ 插件自述的 manifest.executionMode **不得**参与判定（否则任何包写一行就绕过沙箱）。
    expect(remote).toContain('import(/* @vite-ignore */ blobUrl)');
    expect(remote).toContain("const isInline = existingPlugin?.executionMode === 'inline'");
    // 只看「用作判定」的形态：注释里提这个字段名是刻意的（防止有人加回来）。
    expect(remote).not.toContain("manifest.executionMode === 'inline'");
    expect(host).toContain("sandbox', PLUGIN_SANDBOX_ATTR");
    const slice = fs.readFileSync(path.join(REPO_ROOT, 'src/hooks/useClassroomSlice.ts'), 'utf8');
    // 执行模式必须来自服务端字段，不能写死 —— 写死 'process' 会让受信 inline 插件
    // 永远进沙箱；写死 'inline' 会让所有插件绕过沙箱。两者都钉住。
    // 字段也必须是 isolation_mode：listPlugins() 的 execution_mode 是加载器代际
    // （esm/legacy），读它会让 inline 永远落回沙箱且不报错。
    expect(slice).toContain('isolation_mode');
    expect(slice).not.toContain("executionMode: 'inline'");
    expect(slice).not.toContain("executionMode: 'process'");
    const dev = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/plugin-center/utils/pluginCenterUtils.ts'),
      'utf8',
    );
    // PL-15 已由 #42 关闭：开发面板改为静态解析 Manifest，不再用 new Function 执行源码。
    expect(dev).not.toContain('new Function');
    // 归一化行尾：Windows 检出为 CRLF，直接匹配 `\n` 会误判。
    const server = fs.readFileSync(path.join(REPO_ROOT, 'server.ts'), 'utf8').replace(/\r\n/g, '\n');
    expect(server).toContain("app.use(\n    '/plugins'");
    expect(server).toContain('getValidSession(token)');
    expect(server).toContain('/plugin-sandbox/frame');
  });
});
