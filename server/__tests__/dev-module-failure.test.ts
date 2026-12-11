/**
 * @vitest-environment node
 */
import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import type { ViteDevServer } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  setErrorCaptureSinkForTests,
  type SanitizedErrorReport,
} from '../../packages/core/observability/error-reporter.js';
import { logger } from '../../packages/core/observability/logger.js';
import { requestObservability } from '../middleware/request-observability.js';
import { isDevModuleRequestPath, normalizeDevModuleUrl } from '../dev/dev-module-paths.js';
import {
  buildDevModuleFailureBody,
  createDevModuleFailureMiddleware,
  isMissingModuleError,
  sanitizeDevModuleDetail,
} from '../dev/module-failure.js';

const ROOT = '/home/dev/project';

function fakeVite(transform: (url: string) => Promise<unknown>): ViteDevServer {
  return {
    config: { root: ROOT },
    environments: { client: { transformRequest: transform } },
  } as unknown as ViteDevServer;
}

function viteError(message: string, code?: string): Error {
  const err = new Error(message);
  if (code) (err as Error & { code: string }).code = code;
  return err;
}

describe('dev 模块失败兜底', () => {
  let server: Server;
  const errors: SanitizedErrorReport[] = [];

  afterEach(async () => {
    setErrorCaptureSinkForTests(null);
    errors.length = 0;
    vi.restoreAllMocks();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  async function listen(app: express.Express): Promise<string> {
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  function buildApp(vite: ViteDevServer): express.Express {
    const app = express();
    app.use(requestObservability());
    app.use(createDevModuleFailureMiddleware(vite));
    app.use((_req, res) => {
      res.status(404).json({ fallback: true, reason: res.locals.httpFailureReason ?? null });
    });
    return app;
  }

  it('识别 dev 模块路径并去掉 Vite 请求装饰', () => {
    expect(isDevModuleRequestPath('/src/features/teacher/PluginView.tsx?t=123')).toBe(true);
    expect(isDevModuleRequestPath('/@fs/tmp/x.tsx')).toBe(true);
    expect(isDevModuleRequestPath('/node_modules/.vite/deps/react.js')).toBe(true);
    expect(isDevModuleRequestPath('/api/lessons')).toBe(false);

    expect(normalizeDevModuleUrl('/src/a.tsx?t=123')).toBe('/src/a.tsx');
    expect(normalizeDevModuleUrl('/src/a.tsx?import&t=123')).toBe('/src/a.tsx');
    expect(normalizeDevModuleUrl('/src/a.tsx?raw')).toBe('/src/a.tsx?raw');
  });

  it('transform 解析失败返回 500，响应与上报带模块和 specifier 且不含绝对路径', async () => {
    setErrorCaptureSinkForTests((report) => errors.push(report));
    const errorSpy = vi.spyOn(logger, 'error');
    const vite = fakeVite(async () => {
      throw viteError(
        'Failed to resolve import "input-switch-polyfill" from "src/components/x.tsx". Does the file exist?',
      );
    });
    const base = await listen(buildApp(vite));

    const res = await fetch(`${base}/src/components/plugin-center/sub-views/PluginMyScopePanel.tsx?t=99`, {
      headers: { 'x-request-id': 'req-devmodule-1' },
    });
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const body = await res.text();
    expect(body).toContain('/src/components/plugin-center/sub-views/PluginMyScopePanel.tsx');
    expect(body).toContain('input-switch-polyfill');
    expect(body).toContain('pnpm install');

    expect(errors).toHaveLength(1);
    expect(errors[0].status).toBe(500);
    expect(errors[0].path).toBe('/src/components/plugin-center/sub-views/PluginMyScopePanel.tsx');
    expect(errors[0].message).toContain('input-switch-polyfill');
    expect(errors[0].requestId).toBe('req-devmodule-1');

    const failureLog = errorSpy.mock.calls.find((call) => call[1] === 'dev.module_transform_failed');
    expect(failureLog).toBeDefined();
    expect((failureLog?.[0] as Record<string, unknown>)?.reason).toBe('dev-module-unresolved');
    expect((failureLog?.[0] as Record<string, unknown>)?.requestId).toBe('req-devmodule-1');
  });

  it('文件不存在（ERR_LOAD_URL）保持 404，只在访问日志补原因', async () => {
    setErrorCaptureSinkForTests((report) => errors.push(report));
    const warnSpy = vi.spyOn(logger, 'warn');
    const vite = fakeVite(async () => {
      throw viteError('Failed to load url /src/missing.tsx. Does the file exist?', 'ERR_LOAD_URL');
    });
    const base = await listen(buildApp(vite));

    const res = await fetch(`${base}/src/missing.tsx`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ fallback: true, reason: 'dev-module-not-found' });
    expect(errors).toHaveLength(0);

    const accessLog = warnSpy.mock.calls.find(
      (call) => call[1] === 'http.request' && (call[0] as Record<string, unknown>)?.path === '/src/missing.tsx',
    );
    expect(accessLog).toBeDefined();
    expect((accessLog?.[0] as Record<string, unknown>)?.reason).toBe('dev-module-not-found');
  });

  it('不处理非 dev 模块路径与已消费的响应', async () => {
    const transform = vi.fn(async () => ({ code: 'export {}' }));
    const vite = fakeVite(transform);
    const app = buildApp(vite);
    const base = await listen(app);

    const res = await fetch(`${base}/api/lessons`);
    expect(res.status).toBe(404);
    expect(transform).not.toHaveBeenCalled();
  });

  it('把仓库根路径替换成占位符并截断超长细节', () => {
    expect(sanitizeDevModuleDetail(`Failed at ${ROOT}/src/a.tsx`, ROOT)).toBe('Failed at <repo>/src/a.tsx');
    expect(sanitizeDevModuleDetail('x'.repeat(5000), ROOT)).toHaveLength(2000);
    expect(isMissingModuleError(viteError('missing', 'ERR_LOAD_URL'))).toBe(true);
    expect(isMissingModuleError(viteError('boom'))).toBe(false);
    expect(buildDevModuleFailureBody('/src/a.tsx', 'boom')).toContain('module: /src/a.tsx');
  });
});
