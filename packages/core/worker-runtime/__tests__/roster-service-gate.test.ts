import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ServiceRegistry } from '../../di/service-registry.js';
import { IClassRosterServiceToken } from '../../di/interfaces.js';
import { ServiceHost } from '../service-host.js';
import type { IWorkerTransport, InvokeMessage } from '../types.js';
import { setAuditSinkForTests, type AuditRecord } from '../../observability/audit-log.js';

const ROSTER = '@openlearn/core:IClassRosterService';

describe('ServiceHost — M4 名册方法级闸门（worker / process 路径）', () => {
  let sr: ServiceRegistry;
  let audit: AuditRecord[];
  let calls: Array<{ method: string; args: unknown[] }>;

  const makeHost = (caps: string[]) =>
    new ServiceHost(
      sr,
      { check: vi.fn().mockReturnValue(true) } as never,
      'plugin:ext-points-mall',
      caps,
      undefined,
      undefined,
      'ext-points-mall',
      undefined,
      new Set([ROSTER]),
    );

  const invoke = async (host: ServiceHost, method: string, args: unknown[]) => {
    const posted: Array<Record<string, unknown>> = [];
    const transport = { postMessage: vi.fn((m) => posted.push(m)) } as unknown as IWorkerTransport;
    const msg: InvokeMessage = { type: 'invoke', invokeId: 'inv-' + method, token: ROSTER, method, args };
    await host.handleInvoke(msg, transport);
    return posted[0];
  };

  beforeEach(async () => {
    audit = [];
    calls = [];
    setAuditSinkForTests((rec) => audit.push(rec));
    sr = new ServiceRegistry();
    await sr.register(IClassRosterServiceToken, {
      listStudentClasses: (...args: unknown[]) => {
        calls.push({ method: 'listStudentClasses', args });
        return [{ id: 'c1', name: '班', studentCount: 2 }];
      },
      listClasses: (...args: unknown[]) => {
        calls.push({ method: 'listClasses', args });
        return [];
      },
      listClassStudents: (...args: unknown[]) => {
        calls.push({ method: 'listClassStudents', args });
        return [];
      },
      getStudent: () => null,
    } as never);
  });

  afterEach(() => setAuditSinkForTests(null));

  it('listStudentClasses：student-data:read 即可读', async () => {
    const host = makeHost(['student-data:read']);
    const res = await invoke(host, 'listStudentClasses', ['stu-1']);
    expect(res.type).toBe('result');
    expect(calls[0]).toMatchObject({ method: 'listStudentClasses', args: ['stu-1'] });
    const a = audit.find((r) => r.event === 'plugin.student_data_access' && r.method === 'listStudentClasses');
    expect(a?.hasCapability).toBe(true);
  });

  it('listStudentClasses：缺 student-data:read 被拒且留审计', async () => {
    const host = makeHost(['management:read']);
    const res = await invoke(host, 'listStudentClasses', ['stu-1']);
    expect(res.type).toBe('error');
    expect(String(res.message)).toContain('student-data:read');
    expect(calls).toHaveLength(0);
    const a = audit.find((r) => r.event === 'plugin.student_data_access' && r.method === 'listStudentClasses');
    expect(a?.denied).toBe(true);
  });

  it('listClasses：仍需 management:read（保持既有口径）', async () => {
    const denied = await invoke(makeHost(['student-data:read']), 'listClasses', []);
    expect(denied.type).toBe('error');
    expect(String(denied.message)).toContain('management:read');

    const ok = await invoke(makeHost(['management:read']), 'listClasses', []);
    expect(ok.type).toBe('result');
    expect(calls.some((c) => c.method === 'listClasses')).toBe(true);
  });
});
