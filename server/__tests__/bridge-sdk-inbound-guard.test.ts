import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BRIDGE_SDK_CODE } from '../utils/bridge-sdk.js';

/**
 * IL1FIS：沙箱课件对宿主下行指令的入站校验。
 *
 * 背景：课件 iframe 是 opaque origin（sandbox 无 allow-same-origin）。在这个 realm 里
 * `event.source === window.parent` **恒为 false**（跨源访问拿到的是各自的 WindowProxy
 * 包装，身份比较不稳定），旧的守卫用它判断来源，于是把所有合法宿主指令都拒收：
 * - 宿主侧表现为 host_command_timeout 刷屏；
 * - 课件侧表现为主题 / 字号 / 上下文永远不生效，也不回 LMS_HOST_ACK。
 *
 * 这里直接观察副作用（__LMS_HOOK_TELEMETRY__ / __LMS_CONTEXT__）来断言守卫是否放行。
 */

type AnyWindow = Record<string, unknown> & { parent: unknown };
const w = window as unknown as AnyWindow;

const HOST_ORIGIN = 'http://localhost:9000';

function loadSdk(): void {
  delete w.LMS;
  w.__LMS_HOST_ORIGIN__ = HOST_ORIGIN;
  w.__LMS_ENFORCE_ORIGIN__ = false;
  new Function(BRIDGE_SDK_CODE)();
}

/** 一个与 window 不同源的「父窗口」替身：模拟 opaque origin 下身份比较不相等的场景。 */
function foreignParentSource(): MessageEventSource {
  const proxy = new Proxy(
    {},
    {
      get: () => () => undefined,
    },
  );
  return proxy as unknown as MessageEventSource;
}

function dispatchHostCommand(data: Record<string, unknown>, source: MessageEventSource | null, origin: string): void {
  window.dispatchEvent(new MessageEvent('message', { data, source, origin } as MessageEventInit));
}

beforeEach(() => {
  delete w.__LMS_HOOK_TELEMETRY__;
  delete w.__LMS_CONTEXT__;
});

afterEach(() => {
  delete w.LMS;
  delete w.__LMS_HOST_ORIGIN__;
  delete w.__LMS_ENFORCE_ORIGIN__;
  delete w.__LMS_HOOK_TELEMETRY__;
  delete w.__LMS_CONTEXT__;
});

describe('IL1FIS 沙箱课件的宿主指令入站校验', () => {
  it('来源身份比较不相等时，仍接受来自宿主 origin 的指令（不依赖 source===parent）', () => {
    loadSdk();

    dispatchHostCommand(
      { type: 'LMS_HOST_COMMAND', event: 'hook-telemetry:changed', payload: { enabled: true } },
      foreignParentSource(),
      HOST_ORIGIN,
    );

    expect(w.__LMS_HOOK_TELEMETRY__).toBe(true);
  });

  it('host_command 带 requestId 时回执 ACK（沙箱下同样成立）', () => {
    loadSdk();
    const posted: unknown[] = [];
    const original = window.parent.postMessage;
    (window.parent as unknown as { postMessage: unknown }).postMessage = (msg: unknown, ...rest: unknown[]) => {
      posted.push([msg, ...rest]);
      return undefined;
    };

    try {
      dispatchHostCommand(
        { type: 'LMS_HOST_COMMAND', event: 'context:changed', requestId: 'cmd_test_1', payload: {} },
        foreignParentSource(),
        HOST_ORIGIN,
      );
    } finally {
      (window.parent as unknown as { postMessage: unknown }).postMessage = original;
    }

    const ack = posted
      .map((p) => (Array.isArray(p) ? p[0] : p))
      .find((m) => (m as { type?: string })?.type === 'LMS_HOST_ACK');
    expect(ack).toBeTruthy();
    expect((ack as { requestId?: string }).requestId).toBe('cmd_test_1');
  });

  it('来自 "null" origin 的消息仍被拒收（安全边界不放松）', () => {
    loadSdk();

    dispatchHostCommand(
      { type: 'LMS_HOST_COMMAND', event: 'hook-telemetry:changed', payload: { enabled: true } },
      foreignParentSource(),
      'null',
    );

    expect(w.__LMS_HOOK_TELEMETRY__).toBeUndefined();
  });

  it('来自自身窗口（event.source === window）的消息被拒收', () => {
    loadSdk();

    dispatchHostCommand(
      { type: 'LMS_HOST_COMMAND', event: 'hook-telemetry:changed', payload: { enabled: true } },
      window as unknown as MessageEventSource,
      HOST_ORIGIN,
    );

    expect(w.__LMS_HOOK_TELEMETRY__).toBeUndefined();
  });
});
