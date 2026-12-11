/**
 * dev 模块失败兜底（Issue IL1XYX）。
 *
 * Vite 以 `middlewareMode: true` 挂载时，内部的 errorMiddleware 只把错误打到终端，
 * 然后 `next()`（不写响应、不把 error 交回 Express）。于是模块 transform / import
 * 解析失败最终落到 Express 默认 404，日志里只有一条无原因的 `status: 404`。
 *
 * 这里在 `vite.middlewares` 之后挂一层兜底：只处理 GET/HEAD 的 dev 模块请求，
 * 重新跑一次 `transformRequest` 拿到真实失败原因。文件本身不存在仍按 404 放行
 * （保持语义），真正的解析 / transform 失败返回 500、写结构化日志并触发错误上报。
 *
 * 不做的事：
 * - 不把生产静态资源 404 改成 500（本中间件只在 dev 挂载）；
 * - 不在响应体 / 日志里回显仓库绝对路径与堆栈中的本机路径。
 */
import type { NextFunction, Request, Response } from 'express';
import type { ViteDevServer } from 'vite';
import { captureError } from '../../packages/core/observability/error-reporter.js';
import { logger } from '../../packages/core/observability/logger.js';
import { isDevModuleRequestPath, normalizeDevModuleUrl } from './dev-module-paths.js';

/** 文件确实不存在（ERR_LOAD_URL）不属于「transform 失败」，应保持 404。 */
const MISSING_MODULE_CODES = new Set(['ERR_LOAD_URL', 'ERR_LOAD_PUBLIC_URL']);

const MAX_DETAIL_LENGTH = 2000;

type RequestWithId = Request & { requestId?: string };
type ObservabilityLocals = { errorCaptured?: boolean; httpFailureReason?: string };

function errorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return undefined;
}

/** 把仓库根路径替换成 `<repo>`，避免把本机绝对路径写进响应与日志。 */
export function sanitizeDevModuleDetail(value: string, root: string): string {
  const normalizedRoot = root.replace(/\/+$/, '');
  const withoutRoot = normalizedRoot ? value.split(normalizedRoot).join('<repo>') : value;
  return withoutRoot.slice(0, MAX_DETAIL_LENGTH);
}

export function isMissingModuleError(err: unknown): boolean {
  const code = errorCode(err);
  return code !== undefined && MISSING_MODULE_CODES.has(code);
}

/** 可诊断的 500 响应体：模块路径 + 真实失败原因 + 常见成因。 */
export function buildDevModuleFailureBody(moduleUrl: string, detail: string): string {
  return [
    'openlearn dev: module transform failed',
    `module: ${moduleUrl}`,
    `reason: ${detail}`,
    '',
    '常见原因：依赖未安装（先 pnpm install），或 import specifier 拼写错误。',
    '完整堆栈见 logs/openlearn.log，可用响应头 x-request-id 关联。',
    '',
  ].join('\n');
}

export function createDevModuleFailureMiddleware(vite: ViteDevServer) {
  return async function devModuleFailureMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    const rawUrl = req.originalUrl || req.url || '';
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    if (!isDevModuleRequestPath(rawUrl)) {
      next();
      return;
    }
    if (res.headersSent || res.writableEnded) {
      next();
      return;
    }

    const moduleUrl = normalizeDevModuleUrl(rawUrl);
    let err: unknown;
    try {
      // 重新执行一次 transform：Vite 的 errorMiddleware 已经把原始错误吞掉，只能据此取回原因。
      await vite.environments.client.transformRequest(moduleUrl);
    } catch (caught) {
      err = caught;
    }

    if (!err) {
      // Vite 没有失败也没有消费响应：交给后续中间件（最终仍是 404）。
      next();
      return;
    }

    if (isMissingModuleError(err)) {
      // 文件确实不存在：保持 404，只给访问日志补一个可检索的原因。
      (res.locals as ObservabilityLocals).httpFailureReason = 'dev-module-not-found';
      next();
      return;
    }

    const root = vite.config.root;
    const detail = sanitizeDevModuleDetail(err instanceof Error ? err.message : String(err), root);
    const stack = err instanceof Error && err.stack ? sanitizeDevModuleDetail(err.stack, root) : undefined;
    const requestId = (req as RequestWithId).requestId;
    const locals = res.locals as ObservabilityLocals;
    locals.errorCaptured = true;
    locals.httpFailureReason = 'dev-module-unresolved';

    logger.error(
      {
        requestId,
        method: req.method,
        path: moduleUrl,
        reason: 'dev-module-unresolved',
        module: moduleUrl,
        detail,
      },
      'dev.module_transform_failed',
    );
    captureError({
      source: 'http',
      message: `Dev module transform failed for ${moduleUrl}: ${detail}`,
      name: err instanceof Error ? err.name : 'Error',
      stack,
      status: 500,
      method: req.method,
      path: moduleUrl,
      requestId,
    });

    res.status(500).type('text/plain; charset=utf-8').send(buildDevModuleFailureBody(moduleUrl, detail));
  };
}
