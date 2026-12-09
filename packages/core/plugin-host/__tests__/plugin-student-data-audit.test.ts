import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { buildContext } from '../context-builder.js';
import { ResourceTracker } from '../resource-tracker.js';
import { ServiceRegistry } from '../../di/service-registry.js';
import {
  ICommandBusServiceToken,
  IEventBusServiceToken,
  IActionRegistryServiceToken,
  ICapabilityServiceToken,
  IProcessServiceToken,
  IStorageServiceToken,
  IAIServiceToken,
  IPointsLedgerServiceToken,
  IPointsDimensionRegistryToken,
  ICreditAwardServiceToken,
  IRewardCatalogServiceToken,
  ICreditRedemptionServiceToken,
  IRewardCatalogAdminServiceToken,
  IRewardFulfillmentRegistryToken,
  type IPointsLedgerService,
} from '../../di/interfaces.js';
import { PointsLedgerService } from '../../di/points-ledger-service.js';
import { CreditAwardService } from '../../di/credit-award-service.js';
import { CAP_STUDENT_DATA_READ, CAP_STUDENT_DATA_WRITE } from '../method-policy.js';
import { setAuditSinkForTests, type AuditRecord } from '../../observability/audit-log.js';
import { ServiceHost } from '../../worker-runtime/service-host.js';
import type { IWorkerTransport, InvokeMessage } from '../../worker-runtime/types.js';

describe('Plugin Student Data Privacy & Audit (Issue #145)', () => {
  let db: Database.Database;
  let serviceRegistry: ServiceRegistry;
  let tracker: ResourceTracker;
  let auditLogs: AuditRecord[] = [];
  let mockLedger: IPointsLedgerService;

  beforeEach(async () => {
    auditLogs = [];
    setAuditSinkForTests((rec) => auditLogs.push(rec));

    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        source TEXT NOT NULL,
        payload TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        correlationId TEXT
      );
      CREATE TABLE IF NOT EXISTS plugin_storage (
        plugin_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (plugin_id, key)
      );
    `);

    serviceRegistry = new ServiceRegistry();
    tracker = new ResourceTracker();

    await serviceRegistry.register(ICommandBusServiceToken, {
      execute: vi.fn(),
      registerHandler: vi.fn(),
      unregisterHandler: vi.fn(),
      createCommand: vi.fn(),
      setInterceptor: vi.fn(),
    } as any);
    await serviceRegistry.register(IEventBusServiceToken, {
      publish: vi.fn(),
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    } as any);
    await serviceRegistry.register(IActionRegistryServiceToken, {
      register: vi.fn(),
      unregister: vi.fn(),
      getAllActions: vi.fn().mockResolvedValue([]),
      getAgentTools: vi.fn().mockResolvedValue([]),
    } as any);
    await serviceRegistry.register(ICapabilityServiceToken, {
      grant: vi.fn(),
      revokeAll: vi.fn(),
      check: vi.fn().mockResolvedValue(true),
    } as any);
    await serviceRegistry.register(IProcessServiceToken, {
      spawn: vi.fn(),
      kill: vi.fn(),
      registerHandler: vi.fn(),
      unregisterHandler: vi.fn(),
      registerInterval: vi.fn(),
      restore: vi.fn(),
      getProcessOwner: vi.fn().mockReturnValue(undefined),
    } as any);
    await serviceRegistry.register(IStorageServiceToken, {
      get: vi.fn(),
      set: vi.fn(),
      delete: vi.fn(),
    } as any);
    await serviceRegistry.register(IAIServiceToken, {
      generateText: vi.fn(),
    } as any);

    mockLedger = {
      addPoints: vi.fn(async (studentId, classId, dim, delta, reason, pluginId) => ({
        id: 'pt-1',
        studentId,
        classId,
        dimensionId: dim,
        deltaPoints: delta,
        reason,
        pluginId,
        createdAt: Date.now(),
      })),
      getLogs: vi.fn(async (studentId) => [
        {
          id: 'log-1',
          studentId,
          classId: 'c-1',
          dimensionId: 'dim-1',
          deltaPoints: 10,
          reason: 'good job',
          createdAt: Date.now(),
        },
      ]),
      getStudentTotalByDimension: vi.fn(async () => 50),
      getStudentDimensionSummary: vi.fn(async () => ({ 'dim-1': 50 })),
    };

    await serviceRegistry.register(IPointsLedgerServiceToken, mockLedger);
  });

  afterEach(() => {
    setAuditSinkForTests(null);
    db.close();
  });

  describe('Inline Plugin PointsLedger Wrapping', () => {
    it('当插件声明 student-data:read 能力时，访问学生积分数据记录审计且未被拒绝', async () => {
      const manifest: any = {
        id: 'test-audit-plugin',
        name: 'Test Audit Plugin',
        version: '1.0.0',
        main: 'index.js',
        capabilitiesProposed: [CAP_STUDENT_DATA_READ],
      };

      const ctx = await buildContext(serviceRegistry, tracker, 'test-audit-plugin', manifest, db);
      const ledger = ctx.services.pointsLedger as IPointsLedgerService;
      expect(ledger).toBeDefined();

      const logs = await ledger.getLogs('stu-101', 'class-1');
      expect(logs).toHaveLength(1);
      expect(mockLedger.getLogs).toHaveBeenCalledWith('stu-101', 'class-1');

      const audit = auditLogs.find((r) => r.event === 'plugin.student_data_access');
      expect(audit).toBeDefined();
      expect(audit?.pluginId).toBe('test-audit-plugin');
      expect(audit?.studentId).toBe('stu-101');
      expect(audit?.method).toBe('getLogs');
      expect(audit?.operation).toBe('read');
      expect(audit?.hasCapability).toBe(true);
      expect(audit?.denied).toBeUndefined();
    });

    it('当插件未声明 student-data:read 能力时，读取被拒绝且不触达账本（Issue #225）', async () => {
      const manifest: any = {
        id: 'test-legacy-plugin',
        name: 'Legacy Plugin',
        version: '1.0.0',
        main: 'index.js',
        capabilitiesProposed: [], // 未声明能力
      };

      const ctx = await buildContext(serviceRegistry, tracker, 'test-legacy-plugin', manifest, db);
      const ledger = ctx.services.pointsLedger as IPointsLedgerService;

      // Issue #225：此前是「告警后放行」，现在真正阻断。
      await expect(ledger.getStudentDimensionSummary('stu-202', 'class-1')).rejects.toThrow(/student-data:read/);
      expect(mockLedger.getStudentDimensionSummary).not.toHaveBeenCalled();

      const audit = auditLogs.find((r) => r.event === 'plugin.student_data_access');
      expect(audit).toBeDefined();
      expect(audit?.studentId).toBe('stu-202');
      expect(audit?.method).toBe('getStudentDimensionSummary');
      expect(audit?.operation).toBe('read');
      expect(audit?.hasCapability).toBe(false);
      expect(audit?.denied).toBe(true);
    });

    it('当插件只声明 read 时，addPoints 写入被拒绝且不产生积分变更（Issue #225）', async () => {
      const manifest: any = {
        id: 'test-writer-plugin',
        name: 'Writer Plugin',
        version: '1.0.0',
        main: 'index.js',
        capabilitiesProposed: [CAP_STUDENT_DATA_READ], // 只有 read，没有 write
      };

      const ctx = await buildContext(serviceRegistry, tracker, 'test-writer-plugin', manifest, db);
      const ledger = ctx.services.pointsLedger as IPointsLedgerService;

      await expect(ledger.addPoints('stu-303', 'class-1', 'dim-1', 5, '课堂表现优秀')).rejects.toThrow(
        /student-data:write/,
      );
      expect(mockLedger.addPoints).not.toHaveBeenCalled();

      const audit = auditLogs.find((r) => r.event === 'plugin.student_data_access' && r.operation === 'write');
      expect(audit).toBeDefined();
      expect(audit?.studentId).toBe('stu-303');
      expect(audit?.method).toBe('addPoints');
      expect(audit?.hasCapability).toBe(false);
      expect(audit?.denied).toBe(true);
    });
  });

  describe('Worker Mode ServiceHost PointsLedger RPC Intercept', () => {
    it('Worker 插件通过 RPC 调用 PointsLedger 时，记录统一审计日志', async () => {
      const postedMessages: unknown[] = [];
      const mockTransport = {
        postMessage: vi.fn((msg) => postedMessages.push(msg)),
      } as unknown as IWorkerTransport;
      const mockCapGuard: any = { check: vi.fn().mockReturnValue(true) };

      const serviceHost = new ServiceHost(
        serviceRegistry,
        mockCapGuard,
        'plugin:ext-worker-hub',
        [CAP_STUDENT_DATA_READ],
        undefined,
        undefined,
        'ext-worker-hub',
        undefined,
        new Set(['@openlearn/core:IPointsLedgerService']),
      );

      const invokeMsg: InvokeMessage = {
        type: 'invoke',
        invokeId: 'inv-1',
        token: '@openlearn/core:IPointsLedgerService',
        method: 'getLogs',
        args: ['stu-worker-1', 'class-1'],
      };

      await serviceHost.handleInvoke(invokeMsg, mockTransport);

      const audit = auditLogs.find((r) => r.event === 'plugin.student_data_access');
      expect(audit).toBeDefined();
      expect(audit?.pluginId).toBe('ext-worker-hub');
      expect(audit?.studentId).toBe('stu-worker-1');
      expect(audit?.method).toBe('getLogs');
      expect(audit?.operation).toBe('read');
      expect(audit?.hasCapability).toBe(true);
      expect(audit?.denied).toBeUndefined();

      expect(postedMessages).toContainEqual(
        expect.objectContaining({
          type: 'result',
          invokeId: 'inv-1',
        }),
      );
    });

    it('Worker 插件未声明 student-data:write 调用写入时被拒绝，且不产生积分变更（Issue #225）', async () => {
      const postedMessages: unknown[] = [];
      const mockTransport = {
        postMessage: vi.fn((msg) => postedMessages.push(msg)),
      } as unknown as IWorkerTransport;
      const mockCapGuard: any = { check: vi.fn().mockReturnValue(true) };

      const serviceHost = new ServiceHost(
        serviceRegistry,
        mockCapGuard,
        'plugin:ext-worker-unauthorized',
        ['grades:read'], // 没有 student-data:write
        undefined,
        undefined,
        'ext-worker-unauthorized',
        undefined,
        new Set(['@openlearn/core:IPointsLedgerService']),
      );

      const invokeMsg: InvokeMessage = {
        type: 'invoke',
        invokeId: 'inv-2',
        token: '@openlearn/core:IPointsLedgerService',
        method: 'addPoints',
        args: ['stu-worker-2', 'class-1', 'dim-1', 10, 'bonus'],
      };

      await serviceHost.handleInvoke(invokeMsg, mockTransport);

      // 调用被拒：返回错误而不是结果
      expect(postedMessages).toContainEqual(
        expect.objectContaining({
          type: 'error',
          invokeId: 'inv-2',
        }),
      );
      const err = postedMessages.find(
        (m): m is { code?: string; message?: string } => (m as { type?: string })?.type === 'error',
      );
      expect(err?.code).toBe('WorkerCapabilityError');
      expect(err?.message).toContain('student-data:write');

      // 关键：积分账本**未被调用** —— 不产生任何积分变更
      expect(mockLedger.addPoints).not.toHaveBeenCalled();

      const audit = auditLogs.find((r) => r.event === 'plugin.student_data_access' && r.studentId === 'stu-worker-2');
      expect(audit).toBeDefined();
      expect(audit?.operation).toBe('write');
      expect(audit?.hasCapability).toBe(false);
      expect(audit?.denied).toBe(true);
    });

    it('Worker 插件带幂等键写积分收敛到统一发放服务，重复键不重复加分（W1）', async () => {
      // 真实账本/发放服务 + 内存库，验证插件路径的幂等与审计归因。
      db.exec(`
        CREATE TABLE student_point_logs (
          id TEXT PRIMARY KEY, student_id TEXT NOT NULL, class_id TEXT NOT NULL,
          dimension_id TEXT NOT NULL, plugin_id TEXT, delta_points REAL NOT NULL,
          reason TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE credit_awards (
          id TEXT PRIMARY KEY, student_id TEXT NOT NULL, class_id TEXT NOT NULL,
          dimension_id TEXT NOT NULL, delta_points REAL NOT NULL, source TEXT NOT NULL,
          reason TEXT NOT NULL, idempotency_key TEXT NOT NULL, point_log_id TEXT NOT NULL,
          actor_id TEXT, created_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX uq_credit_awards_idem ON credit_awards(student_id, idempotency_key);
        CREATE TABLE class_students (
          class_id TEXT NOT NULL, student_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
          PRIMARY KEY (class_id, student_id)
        );
        INSERT INTO class_students VALUES ('class-1', 'stu-worker-writer', 0);
      `);
      const awardDb = db as unknown as Database.Database;
      await serviceRegistry.register(
        ICreditAwardServiceToken,
        new CreditAwardService(awardDb, new PointsLedgerService(awardDb)),
      );

      const postedMessages: unknown[] = [];
      const mockTransport = {
        postMessage: vi.fn((msg) => postedMessages.push(msg)),
      } as unknown as IWorkerTransport;
      const mockCapGuard = { check: vi.fn().mockReturnValue(true) } as unknown as ConstructorParameters<
        typeof ServiceHost
      >[1];
      const serviceHost = new ServiceHost(
        serviceRegistry,
        mockCapGuard,
        'plugin:ext-worker-writer',
        [CAP_STUDENT_DATA_WRITE],
        undefined,
        undefined,
        'ext-worker-writer',
        undefined,
        new Set(['@openlearn/core:IPointsLedgerService']),
      );

      const invoke = (invokeId: string): InvokeMessage => ({
        type: 'invoke',
        invokeId,
        token: '@openlearn/core:IPointsLedgerService',
        method: 'addPoints',
        args: ['stu-worker-writer', 'class-1', 'reward_credit', 10, '课堂表现', undefined, 'idem-plugin-1'],
      });

      await serviceHost.handleInvoke(invoke('inv-w1'), mockTransport);
      await serviceHost.handleInvoke(invoke('inv-w2'), mockTransport);

      const results = postedMessages.filter(
        (m): m is { type: string; value: { id: string } } => (m as { type?: string })?.type === 'result',
      );
      expect(results).toHaveLength(2);
      expect(results[1].value.id).toBe(results[0].value.id);
      expect((db.prepare('SELECT COUNT(*) AS n FROM credit_awards').get() as { n: number }).n).toBe(1);
      expect(
        (
          db
            .prepare('SELECT COALESCE(SUM(delta_points), 0) AS n FROM student_point_logs WHERE student_id = ?')
            .get('stu-worker-writer') as { n: number }
        ).n,
      ).toBe(10);
      // 审计来源为 plugin:<id>，而非裸账本写入。
      expect(mockLedger.addPoints).not.toHaveBeenCalled();
      const audit = auditLogs.find(
        (r) => r.event === 'plugin.student_data_access' && r.studentId === 'stu-worker-writer',
      );
      expect(audit?.operation).toBe('write');
      expect(audit?.hasCapability).toBe(true);
    });
  });

  describe('M3：Inline 奖励服务包装层（能力 + 审计 + owner 注入）', () => {
    let awardInput: Record<string, unknown> | undefined;
    let redeemInput: Record<string, unknown> | undefined;
    let adminArgs: unknown[] | undefined;
    let registryArgs: unknown[] | undefined;

    beforeEach(async () => {
      awardInput = undefined;
      redeemInput = undefined;
      adminArgs = undefined;
      registryArgs = undefined;
      await serviceRegistry.register(IRewardCatalogServiceToken, {
        getById: () => ({ id: 'r1' }),
        listAvailable: () => [{ id: 'r1' }],
      } as never);
      await serviceRegistry.register(ICreditAwardServiceToken, {
        award: (input: Record<string, unknown>) => {
          awardInput = input;
          return { ok: true };
        },
      } as never);
      await serviceRegistry.register(ICreditRedemptionServiceToken, {
        redeem: (input: Record<string, unknown>) => {
          redeemInput = input;
          return { ok: true, redemptionId: 'red-1' };
        },
        getBalance: () => 5,
        getRedemptions: () => [],
        refund: () => ({ ok: true }),
      } as never);
      await serviceRegistry.register(IRewardCatalogAdminServiceToken, {
        create: (...args: unknown[]) => {
          adminArgs = args;
          return { id: 'n' };
        },
        update: () => null,
        setStatus: () => true,
      } as never);
      await serviceRegistry.register(IRewardFulfillmentRegistryToken, {
        register: (...args: unknown[]) => {
          registryArgs = args;
          return { dispose() {} };
        },
        get: () => undefined,
        list: () => [],
        unregisterByOwner: () => 1,
      } as never);
      db.exec(`
        CREATE TABLE IF NOT EXISTS class_students (
          class_id TEXT NOT NULL, student_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
          PRIMARY KEY (class_id, student_id)
        )
      `);
      db.prepare('DELETE FROM class_students WHERE class_id = ?').run('cls-1');
      db.prepare('INSERT INTO class_students (class_id, student_id, joined_at) VALUES (?, ?, ?)').run(
        'cls-1',
        'enrolled-stu',
        0,
      );
    });

    const ctxFor = (capabilitiesProposed: string[]) =>
      buildContext(
        serviceRegistry,
        tracker,
        'ext-mall',
        { id: 'ext-mall', name: 'Mall', version: '1.0.0', main: 'index.js', capabilitiesProposed } as never,
        db,
      );

    it('无写能力：creditAward.award 被拒且留审计', async () => {
      const ctx = await ctxFor(['student-data:read']);
      expect(() =>
        ctx.services.creditAward!.award({
          studentId: 's1',
          classId: 'cls-1',
          dimensionId: 'reward_credit',
          deltaPoints: 1,
          source: 'manual',
          idempotencyKey: 'k',
          reason: 'r',
        }),
      ).toThrow();
      expect(awardInput).toBeUndefined();
      const a = auditLogs.find((r) => r.method === 'award');
      expect(a?.denied).toBe(true);
    });

    it('有写能力：award 放行且 source 注入 plugin:<id>', async () => {
      const ctx = await ctxFor(['student-data:write']);
      await ctx.services.creditAward!.award({
        studentId: 's1',
        classId: 'cls-1',
        dimensionId: 'reward_credit',
        deltaPoints: 1,
        source: 'manual',
        idempotencyKey: 'k',
        reason: 'r',
      });
      expect(awardInput?.source).toBe('plugin:ext-mall');
    });

    it('兑换 B7：学生不在班级时拒绝', async () => {
      const ctx = await ctxFor(['student-data:write']);
      expect(() =>
        ctx.services.creditRedemption!.redeem({
          studentId: 'ghost-stu',
          classId: 'cls-1',
          rewardId: 'r1',
          idempotencyKey: 'k',
        }),
      ).toThrow('不在该班级');
      expect(redeemInput).toBeUndefined();
    });

    it('目录写端口：缺 reward:manage 被拒；具备时 owner 注入', async () => {
      const denied = await ctxFor([]);
      expect(() => denied.services.rewardCatalogAdmin!.create({ id: 'x', name: 'x', costPoints: 1 })).toThrow();

      const ok = await ctxFor(['reward:manage']);
      ok.services.rewardCatalogAdmin!.create({ id: 'x', name: 'x', costPoints: 1 });
      expect(adminArgs?.[1]).toBe('ext-mall');
    });

    it('履约注册表：register owner 注入为插件身份', async () => {
      const ctx = await ctxFor(['reward:manage']);
      ctx.services.rewardFulfillmentRegistry!.register({
        kind: 'pet-food',
        fulfill: async () => ({ ok: true }),
      } as never);
      expect(registryArgs?.[1]).toBe('ext-mall');
    });

    it('积分事件订阅：缺 student-data:read 或 subscribes 时被拒', async () => {
      const noCap = await ctxFor(['student-data:write']);
      await expect(noCap.services.eventBus!.subscribe('points.awarded', () => {})).rejects.toBeTruthy();

      const noDecl = await ctxFor(['student-data:read']);
      await expect(noDecl.services.eventBus!.subscribe('points.awarded', () => {})).rejects.toBeTruthy();
    });
  });
});
