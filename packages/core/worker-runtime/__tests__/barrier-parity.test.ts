/**
 * B-2 / B-3 回归测试：白名单精确匹配 + Barrier 2 两端语义一致。
 *
 * 两个缺陷都是「同一份规则写了两遍，且两遍不一致」：
 *
 * - B-2：敏感服务白名单用 `dep.includes(tokenName)` 子串匹配。manifest 写
 *   `requires: ['@evil/x:MyISemesterGradeServiceThing']` 即可命中 `ISemesterGradeService`，
 *   拿到写入学期成绩的权限；后端 points 白名单同理（`IAmPointsLedgerServiceButFake`）。
 *
 * - B-3：Barrier 2（manifest 未声明 capability 时降级只读）在两端有两种语义 ——
 *   后端 `msg.method !== 'get'`（仅方法名恰好为 get）vs 前端 `!msg.method.startsWith('get')`。
 *   后果：`getUserList` / `getAllActions` 在 server worker 里被拒、在浏览器 worker 里放行。
 */
import { describe, it, expect } from 'vitest';
import { computeAllowedWorkerTokens } from '../worker-manager.js';

const POINTS_DIM = '@openlearn/core:IPointsDimensionRegistry';
const POINTS_LEDGER = '@openlearn/core:IPointsLedgerService';

/** 构造最小合法 Manifest —— computeAllowedWorkerTokens 的入参类型要求 id/name/version/main */
function manifest(fields: { requires?: string[]; optional?: string[]; capabilitiesProposed?: string[] }) {
  return { id: 'ext-test-b2', name: 'B2 Test', version: '1.0.0', main: 'index.js', ...fields };
}

describe('B-2：积分服务白名单必须精确匹配', () => {
  it('声明依赖 + 相关能力时授予（按能力条件、逐 Token 判定）', () => {
    const tokens = computeAllowedWorkerTokens(
      manifest({ requires: [`${POINTS_LEDGER}@^1.0.0`], capabilitiesProposed: ['student-data:write'] }),
    );
    expect(tokens).toContain(POINTS_LEDGER);
    // 逐 Token：只声明了 ledger，不再连带授予维度注册表（M3 起更精确）
    expect(tokens).not.toContain(POINTS_DIM);

    const withDim = computeAllowedWorkerTokens(
      manifest({
        requires: [POINTS_LEDGER, POINTS_DIM],
        capabilitiesProposed: ['student-data:write', 'student-data:read'],
      }),
    );
    expect(withDim).toContain(POINTS_DIM);
  });

  it('只声明依赖、未声明任何相关能力时不授予句柄', () => {
    const tokens = computeAllowedWorkerTokens(manifest({ requires: [POINTS_LEDGER] }));
    expect(tokens).not.toContain(POINTS_LEDGER);
  });

  it('省略版本范围时同样授予（manifest 允许裸写法）', () => {
    const tokens = computeAllowedWorkerTokens(
      manifest({ requires: [POINTS_LEDGER], capabilitiesProposed: ['student-data:read'] }),
    );
    expect(tokens).toContain(POINTS_LEDGER);
  });

  it('在 optional 中声明也授予（带相关能力）', () => {
    const tokens = computeAllowedWorkerTokens(
      manifest({ optional: [POINTS_LEDGER], capabilitiesProposed: ['student-data:write'] }),
    );
    expect(tokens).toContain(POINTS_LEDGER);
  });

  it('未声明任何依赖时不授予', () => {
    const tokens = computeAllowedWorkerTokens(manifest({ requires: ['@openlearn/core:ICommandBusService@^1.0.0'] }));
    expect(tokens).not.toContain(POINTS_LEDGER);
    expect(tokens).not.toContain(POINTS_DIM);
  });

  it('伪造的相似 Token 名不再命中（原缺陷）', () => {
    // 修复前：`'IAmPointsLedgerServiceButFake'.includes('IPointsLedgerService')` 为 false，
    // 但 `'@x/x:IAmPointsLedgerService'` 之类包含目标串的条目会命中 —— 此处覆盖该形态
    const forged = computeAllowedWorkerTokens(manifest({ requires: ['@evil/x:IAmPointsLedgerServiceButFake'] }));
    expect(forged).not.toContain(POINTS_LEDGER);

    const forged2 = computeAllowedWorkerTokens(manifest({ requires: ['@evil/x:MyPointsLedgerServicePlus'] }));
    expect(forged2).not.toContain(POINTS_LEDGER);

    // 关键：只有**精确**的 token 名才授予
    const exact = computeAllowedWorkerTokens(manifest({ requires: ['@openlearn/core:IPointsLedgerServiceExtra'] }));
    expect(exact).not.toContain(POINTS_LEDGER);
  });

  it('未声明依赖时，仅有能力也不授予（必须显式声明 Token）', () => {
    const tokens = computeAllowedWorkerTokens(manifest({ capabilitiesProposed: ['student-data:write'] }));
    expect(tokens).not.toContain(POINTS_LEDGER);
  });

  it('M3：目录读 + student-data:read 授予 IRewardCatalogService', () => {
    const catalog = '@openlearn/core:IRewardCatalogService';
    expect(
      computeAllowedWorkerTokens(manifest({ requires: [catalog], capabilitiesProposed: ['student-data:read'] })),
    ).toContain(catalog);
    // 仅有 student-data:write 不足以读目录
    expect(
      computeAllowedWorkerTokens(manifest({ requires: [catalog], capabilitiesProposed: ['student-data:write'] })),
    ).not.toContain(catalog);
  });

  it('M3：目录写端口 / 履约注册表要求 reward:manage', () => {
    const admin = '@openlearn/core:IRewardCatalogAdminService';
    const registry = '@openlearn/core:IRewardFulfillmentRegistry';
    const granted = computeAllowedWorkerTokens(
      manifest({ requires: [admin, registry], capabilitiesProposed: ['reward:manage'] }),
    );
    expect(granted).toContain(admin);
    expect(granted).toContain(registry);

    const denied = computeAllowedWorkerTokens(
      manifest({ requires: [admin, registry], capabilitiesProposed: ['student-data:read'] }),
    );
    expect(denied).not.toContain(admin);
    expect(denied).not.toContain(registry);
  });

  it('M4：名册句柄需声明 Token + student-data:read 或 management:read', () => {
    const roster = '@openlearn/core:IClassRosterService';
    expect(
      computeAllowedWorkerTokens(manifest({ requires: [roster], capabilitiesProposed: ['student-data:read'] })),
    ).toContain(roster);
    expect(
      computeAllowedWorkerTokens(manifest({ requires: [roster], capabilitiesProposed: ['management:read'] })),
    ).toContain(roster);
    expect(
      computeAllowedWorkerTokens(manifest({ requires: [roster], capabilitiesProposed: ['student-data:write'] })),
    ).not.toContain(roster);
  });

  it('M3：统一发放 / 兑换要求 student-data:write', () => {
    const award = '@openlearn/core:ICreditAwardService';
    const redeem = '@openlearn/core:ICreditRedemptionService';
    expect(
      computeAllowedWorkerTokens(manifest({ requires: [award, redeem], capabilitiesProposed: ['student-data:write'] })),
    ).toEqual(expect.arrayContaining([award, redeem]));
    expect(
      computeAllowedWorkerTokens(manifest({ requires: [award, redeem], capabilitiesProposed: ['student-data:read'] })),
    ).not.toContain(award);
  });
});

/**
 * B-3：Barrier 2 只读降级语义。
 *
 * 该规则历史上在前后端各写一遍，靠「源码断言两端一致」防漂移。
 * Phase 0 删除了浏览器侧 Worker 车道（`src/plugin-host/service-host.ts` 全仓从未被
 * `setWorkerManager()` 接线，属死代码），因此现在只剩后端一处实现 ——
 * parity 断言的对象不存在了，改断言后端源码约束 + 纯语义向量。
 */
describe('B-3：Barrier 2 只读降级语义（单运行时）', () => {
  it("后端用 startsWith('get') 判定只读降级", async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');

    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf-8');
    const backend = read('packages/core/worker-runtime/service-host.ts');

    // 后端判定的是**已授予（管理员已审批）**的能力集合（Issue #224）。
    const backendGuard = backend.match(/effectiveCapabilities\.length === 0 && ([^\n]+)/)?.[1]?.trim();

    expect(backendGuard).toBeTruthy();
    expect(backendGuard).toContain("startsWith('get')");
  });

  it('后端读的是已授予集合（声明 ∩ 审批）', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');

    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf-8');
    const backend = read('packages/core/worker-runtime/service-host.ts');

    expect(backend).toContain('effectiveCapabilities');
    // 用正则而非字面量：全仓 prettier（`arrowParens: "always"`）会把
    // `cap =>` 改写成 `(cap) =>`，字面量断言会被纯格式化改动打断。
    expect(backend).toMatch(/declared\.filter\(\(?cap\)?\s*=>\s*guard\.check/);
  });

  it('getUserList / getAllActions 判定结果相同（只读降级放行）', () => {
    const isReadOnlyAllowed = (method: string) => method.startsWith('get');
    for (const m of ['get', 'getUserList', 'getAllActions', 'getActionByCommandType']) {
      expect(isReadOnlyAllowed(m), m).toBe(true);
    }
    for (const m of ['prepare', 'run', 'exec', 'insert', 'update', 'delete']) {
      expect(isReadOnlyAllowed(m), m).toBe(false);
    }
  });
});
