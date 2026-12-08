import { describe, it, expect } from 'vitest';
import { BaseActivityProvider } from '../provider.js';
import { ActivityRegistry } from '../registry.js';
import type { ActivityContext } from '../types.js';

function makeContext(seen: string[]): ActivityContext {
  return {
    commandBus: {
      createCommand: (type: string, payload: unknown, actorId: string) => {
        seen.push(actorId);
        return { id: 'cmd-1', type, payload, actorId, timestamp: Date.now() };
      },
      execute: async () => ({ ok: true }),
    },
    eventBus: { publish: () => {} },
    actionRegistry: {},
    capability: { check: async () => true },
    ai: {},
  } as unknown as ActivityContext;
}

function makeProvider(): BaseActivityProvider {
  return new BaseActivityProvider({
    descriptor: {
      id: 'official_vote',
      name: 'Vote',
      category: 'engagement',
      supportedRoles: ['teacher'],
      version: '1.0.0',
      provider: 'official',
      commandType: 'vote.create',
    },
  });
}

describe('ActivityProvider actorId forwarding', () => {
  it('start() 使用 context.actorId 派发命令', async () => {
    const seen: string[] = [];
    await makeProvider().start({ ...makeContext(seen), actorId: 'user:t1:teacher' });
    expect(seen).toEqual(['user:t1:teacher']);
  });

  it('无 actorId 时回退到 provider id', async () => {
    const seen: string[] = [];
    await makeProvider().start(makeContext(seen));
    expect(seen).toEqual(['official']);
  });

  it('startActivity() 把真实 actorId 注入 provider', async () => {
    const seen: string[] = [];
    const registry = new ActivityRegistry();
    registry.registerProvider(makeProvider());
    await registry.startActivity('official_vote', makeContext(seen), {}, 'user:t1:teacher');
    expect(seen).toEqual(['user:t1:teacher']);
  });
});
