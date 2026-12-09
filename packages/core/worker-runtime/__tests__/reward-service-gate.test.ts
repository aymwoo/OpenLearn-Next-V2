import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ServiceRegistry } from '../../di/service-registry.js';
import {
  ICreditAwardServiceToken,
  IRewardCatalogServiceToken,
  ICreditRedemptionServiceToken,
  IRewardCatalogAdminServiceToken,
  IRewardFulfillmentRegistryToken,
  IDatabaseToken,
} from '../../di/interfaces.js';
import { ServiceHost } from '../service-host.js';
import type { IWorkerTransport, InvokeMessage } from '../types.js';
import { setAuditSinkForTests, type AuditRecord } from '../../observability/audit-log.js';

const TOKENS = [
  '@openlearn/core:ICreditAwardService',
  '@openlearn/core:IRewardCatalogService',
  '@openlearn/core:ICreditRedemptionService',
  '@openlearn/core:IRewardCatalogAdminService',
  '@openlearn/core:IRewardFulfillmentRegistry',
  '@openlearn/core:IDatabase',
];

describe('ServiceHost — M3 积分 / 商城服务闸门（worker 路径）', () => {
  let sr: ServiceRegistry;
  let audit: AuditRecord[];
  let awardInput: Record<string, unknown> | undefined;
  let redeemInput: Record<string, unknown> | undefined;
  let adminCall: { args: unknown[] } | undefined;
  let registryCall: { args: unknown[] } | undefined;

  const makeHost = (caps: string[]) =>
    new ServiceHost(
      sr,
      { check: vi.fn().mockReturnValue(true) } as never,
      'plugin:ext-mall',
      caps,
      undefined,
      undefined,
      'ext-mall',
      undefined,
      new Set(TOKENS),
    );

  const invokeToken = async (host: ServiceHost, token: string, method: string, args: unknown[]) => {
    const posted: Array<Record<string, unknown>> = [];
    const transport = { postMessage: vi.fn((m) => posted.push(m)) } as unknown as IWorkerTransport;
    const msg: InvokeMessage = { type: 'invoke', invokeId: 'inv-' + method, token, method, args };
    await host.handleInvoke(msg, transport);
    return posted[0];
  };

  beforeEach(async () => {
    audit = [];
    setAuditSinkForTests((rec) => audit.push(rec));
    sr = new ServiceRegistry();
    awardInput = undefined;
    redeemInput = undefined;
    adminCall = undefined;
    registryCall = undefined;

    await sr.register(ICreditAwardServiceToken, {
      award: (input: Record<string, unknown>) => {
        awardInput = input;
        return { ok: true, pointLogId: 'pt-1', balanceAfter: 10 };
      },
    } as never);
    await sr.register(IRewardCatalogServiceToken, {
      getById: () => ({ id: 'r1' }),
      listAvailable: () => [{ id: 'r1' }],
    } as never);
    await sr.register(ICreditRedemptionServiceToken, {
      redeem: (input: Record<string, unknown>) => {
        redeemInput = input;
        return { ok: true, redemptionId: 'red-1' };
      },
      getBalance: () => 5,
      getRedemptions: () => [],
      refund: () => ({ ok: true }),
    } as never);
    await sr.register(IRewardCatalogAdminServiceToken, {
      create: (...args: unknown[]) => {
        adminCall = { args };
        return { id: 'new', sourcePluginId: args[1] };
      },
      update: () => null,
      setStatus: () => true,
    } as never);
    await sr.register(IRewardFulfillmentRegistryToken, {
      register: (...args: unknown[]) => {
        registryCall = { args };
        return { dispose() {} };
      },
      get: () => undefined,
      list: () => [],
      unregisterByOwner: () => 1,
    } as never);
    // 假 DB：只有 student_id === 'enrolled-stu' 在 cls-1 内
    await sr.register(IDatabaseToken, {
      prepare: () => ({
        get: (_classId: string, studentId: string) => (studentId === 'enrolled-stu' ? { ok: 1 } : undefined),
      }),
    } as never);
  });

  afterEach(() => setAuditSinkForTests(null));

  it('未声明 student-data:write 时 award 被拒且留审计', async () => {
    const host = makeHost(['student-data:read']);
    const res = await invokeToken(host, '@openlearn/core:ICreditAwardService', 'award', [
      {
        studentId: 's1',
        classId: 'cls-1',
        dimensionId: 'reward_credit',
        deltaPoints: 5,
        source: 'manual',
        idempotencyKey: 'k',
        reason: 'r',
      },
    ]);
    expect(res.type).toBe('error');
    expect(String(res.message)).toContain('student-data:write');
    expect(awardInput).toBeUndefined();
    const a = audit.find((r) => r.event === 'plugin.student_data_access' && r.method === 'award');
    expect(a?.denied).toBe(true);
  });

  it('有写能力时 award 放行，source 由宿主注入为 plugin:<id>', async () => {
    const host = makeHost(['student-data:write']);
    const res = await invokeToken(host, '@openlearn/core:ICreditAwardService', 'award', [
      {
        studentId: 's1',
        classId: 'cls-1',
        dimensionId: 'reward_credit',
        deltaPoints: 5,
        source: 'manual',
        idempotencyKey: 'k',
        reason: 'r',
      },
    ]);
    expect(res.type).toBe('result');
    expect(awardInput?.source).toBe('plugin:ext-mall');
  });

  it('目录读未声明 student-data:read 时被拒', async () => {
    const host = makeHost(['student-data:write']);
    const res = await invokeToken(host, '@openlearn/core:IRewardCatalogService', 'listAvailable', []);
    expect(res.type).toBe('error');
    expect(String(res.message)).toContain('student-data:read');
  });

  it('兑换 B7：学生不在班级时拒绝（即使有写能力）', async () => {
    const host = makeHost(['student-data:write']);
    const res = await invokeToken(host, '@openlearn/core:ICreditRedemptionService', 'redeem', [
      { studentId: 'ghost-stu', classId: 'cls-1', rewardId: 'r1', idempotencyKey: 'k' },
    ]);
    expect(res.type).toBe('error');
    expect(String(res.message)).toContain('不在该班级');
    expect(redeemInput).toBeUndefined();
  });

  it('兑换 B7：已入班放行，source 注入为插件', async () => {
    const host = makeHost(['student-data:write']);
    const res = await invokeToken(host, '@openlearn/core:ICreditRedemptionService', 'redeem', [
      { studentId: 'enrolled-stu', classId: 'cls-1', rewardId: 'r1', idempotencyKey: 'k' },
    ]);
    expect(res.type).toBe('result');
    expect(redeemInput?.source).toBe('plugin:ext-mall');
  });

  it('目录写端口未声明 reward:manage 时被拒', async () => {
    const host = makeHost(['student-data:write']);
    const res = await invokeToken(host, '@openlearn/core:IRewardCatalogAdminService', 'create', [
      { id: 'x', name: 'x', costPoints: 1 },
    ]);
    expect(res.type).toBe('error');
    expect(String(res.message)).toContain('reward:manage');
    expect(adminCall).toBeUndefined();
  });

  it('目录写端口有 reward:manage 时 owner 强制覆盖为插件身份（自报 owner 无效）', async () => {
    const host = makeHost(['reward:manage']);
    const res = await invokeToken(host, '@openlearn/core:IRewardCatalogAdminService', 'create', [
      { id: 'x', name: 'x', costPoints: 1 },
      'evil-owner',
    ]);
    expect(res.type).toBe('result');
    expect(adminCall?.args[1]).toBe('ext-mall');
    // 多余的自报参数被截断
    expect(adminCall?.args.length).toBe(2);
  });

  it('履约注册表 register 注入 owner 为插件身份', async () => {
    const host = makeHost(['reward:manage']);
    const res = await invokeToken(host, '@openlearn/core:IRewardFulfillmentRegistry', 'register', [
      { kind: 'pet-food', fulfill: async () => ({ ok: true }) },
    ]);
    expect(res.type).toBe('result');
    expect(registryCall?.args[1]).toBe('ext-mall');
  });
});
