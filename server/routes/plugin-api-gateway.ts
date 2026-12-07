/**
 * plugin-api-gateway.ts — 插件安全 RESTful API 网关
 *
 * 架构防线：
 * 1. 命名空间强制隔离：仅拦截 /api/plugins/:pluginId/* 路由
 * 2. 系统保留端点避让：放行 toggle, config, contributions 等平台核心操作
 * 3. 路径遍历防御：规范化路径并阻断 ../ 等攻击
 * 4. 前置认证与 RBAC：支持 Manifest 静态规则匹配，默认要求登录
 * 5. 独立内存限流：按 IP + 插件实施滑动窗口限流，防御 DoS
 * 6. 纯 DTO 转换与 Payload 限制：请求体硬限制 1MB，剥离底层 Socket 与 Cookie 密文
 * 7. 跨线程/Inline 安全派发与 504 超时熔断守卫
 * 8. 响应 Header 安全清洗：强制剥离 Set-Cookie 与高危标头
 *
 * @module
 */

import type { Request, Response, NextFunction } from 'express';
import path from 'node:path';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { getActorId, getCookieToken, getValidSession } from '../middleware/auth.js';
import { resolveSessionRole } from '../services/session-role.js';
import { sendSafeError } from '../utils/error-handler.js';
import type {
  PluginApiRequest,
  PluginApiResponse,
  PluginStreamResponse,
} from '../../packages/core/plugin-host/types.js';
import { compileRoutePattern } from '../../packages/core/plugin-host/http-router.js';
import { isPublicRouteApproved } from '../../packages/core/plugin-host/public-routes.js';
import { parseRequiresEntry } from '../../packages/core/esm-loader/manifest-utils.js';
import { IAuthSessionBridgeToken } from '../../packages/core/di/interfaces.js';
import { runWithLessonViewer } from '../../packages/core/di/lesson-viewer.js';
import { lessonViewerFromRequest } from '../services/lesson-viewer-http.js';
import { checkPluginEffectiveForRequester, type ScopeRequester } from '../services/plugin-user-scope.js';

/** 平台已有的保留管理动作路径（当只有单段子路径且完全匹配时放行给后续 Express 路由） */
const RESERVED_ACTIONS = new Set([
  'config',
  'toggle',
  'contributions',
  'check-update',
  'one-click-update',
  'public-routes',
  'snapshots',
  'rollback',
]);

/** 响应头危险黑名单：绝对禁止插件向外部注入或篡改 */
const FORBIDDEN_RESPONSE_HEADERS = new Set([
  'set-cookie',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'content-security-policy',
  'x-frame-options',
  'transfer-encoding',
  'connection',
  'host',
]);

/** 请求体上限：1MB（针对 JSON/轻量结构） */
const MAX_PAYLOAD_BYTES = 1024 * 1024; // 1MB

/**
 * 轻量滑动窗口内存限流器（按 客户端 IP + 插件 ID 分组）
 */
class PluginRateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();

  /**
   * 检查并递增计数。返回 true 表示放行，false 表示限流。
   */
  consume(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const entry = this.buckets.get(key);

    if (!entry || now > entry.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }

    if (entry.count >= limit) {
      return false;
    }

    entry.count += 1;
    return true;
  }

  /**
   * 清理过期桶
   */
  cleanup(): void {
    const now = Date.now();
    for (const [k, v] of this.buckets) {
      if (now > v.resetAt) {
        this.buckets.delete(k);
      }
    }
  }
}

const rateLimiter = new PluginRateLimiter();
// 每 5 分钟定时清理过期限流桶
setInterval(() => rateLimiter.cleanup(), 5 * 60 * 1000).unref();

/**
 * F-2：把被单段路由参数切碎的**多段 manifest.id** 请求重组为 (manifest.id, subPath)。
 *
 * manifest.id 没有格式约束（`manifest-schema.ts` 的 `id` 只要求非空字符串），
 * 社区市场的 id 校验正则也明确允许 `/` 与 `@`
 * （`community-registry.ts` 的 `PLUGIN_ID_PATTERN`）—— 因此 `@scope/name`
 * 形式的 id 是合法且市场可安装的。
 *
 * 而本文件末尾挂载的网关路由是 `app.all('/api/plugins/:pluginId/*')`：
 * `:pluginId` 是**单段** 参数。对 `/api/plugins/@scope/name/health`，
 * Express 切出 `pluginId='@scope'`、`subPath='name/health'` —— 解析不到任何
 * 插件 ⇒ 404 或错派发。这类插件的 REST 端点形同全部不可达。
 *
 * 重组策略：用「完整路径」匹配**最长的**已安装 manifest.id 前缀
 * （取最长是因为一个 id 可能是另一个的前缀，短匹配会把归属判错）。
 * `%2F` 编码的调用本就工作（解码后单段命中），本函数覆盖未编码形态。
 */
export function resolveScopedPluginId(
  pluginHost: { listInstalledPluginIds(): string[] },
  fullPath: string,
): { manifestId: string; subPath: string } | null {
  const normalized = fullPath.replace(/^\/+/g, '').replace(/\/+$/g, '');
  if (!normalized) return null;
  let best: string | null = null;
  for (const id of pluginHost.listInstalledPluginIds()) {
    if (!id) continue;
    if (normalized === id || normalized.startsWith(`${id}/`)) {
      if (best === null || id.length > best.length) best = id;
    }
  }
  if (!best) return null;
  return { manifestId: best, subPath: normalized === best ? '' : normalized.slice(best.length + 1) };
}

/**
 * 活跃 SSE 流连接计数器（按 IP 与按插件限额，防慢速长连接 DoS 耗尽文件描述符）
 */
class StreamConnectionTracker {
  private ipCounts = new Map<string, number>();
  private pluginCounts = new Map<string, number>();

  /**
   * 尝试获取流连接名额
   */
  tryAcquire(
    ip: string,
    pluginId: string,
    maxIp: number = 5,
    maxPlugin: number = 50,
  ): { success: boolean; reason?: string } {
    const curIp = this.ipCounts.get(ip) || 0;
    if (curIp >= maxIp) {
      return { success: false, reason: `Too many concurrent stream connections for this IP (max ${maxIp})` };
    }

    const curPlugin = this.pluginCounts.get(pluginId) || 0;
    if (curPlugin >= maxPlugin) {
      return { success: false, reason: `Too many concurrent stream connections for plugin (max ${maxPlugin})` };
    }

    this.ipCounts.set(ip, curIp + 1);
    this.pluginCounts.set(pluginId, curPlugin + 1);
    return { success: true };
  }

  /**
   * 释放流连接名额
   */
  release(ip: string, pluginId: string): void {
    const curIp = this.ipCounts.get(ip) || 0;
    if (curIp <= 1) {
      this.ipCounts.delete(ip);
    } else {
      this.ipCounts.set(ip, curIp - 1);
    }

    const curPlugin = this.pluginCounts.get(pluginId) || 0;
    if (curPlugin <= 1) {
      this.pluginCounts.delete(pluginId);
    } else {
      this.pluginCounts.set(pluginId, curPlugin - 1);
    }
  }
}

const streamConnectionTracker = new StreamConnectionTracker();

/**
 * 会话桥特权判定。
 *
 * 与 `PluginHost.checkSemVerCompatibility` 使用同一解析器 `parseRequiresEntry`
 * （`packages/core/plugin-host/core.ts` 对 `manifest.requires` 的版本后缀语法）：
 * 第一个 `@` 是 scope，`/` 之后的第二个 `@` 才是版本范围起点。去掉该后缀后，
 * Token 名必须与 `IAuthSessionBridgeToken.name`
 * （`@openlearn/core:IAuthSessionBridgeService`）全等。
 * 子串匹配会放行 `NotReallyIAuthSessionBridgeServiceX` 这类仿冒声明。
 */
export function manifestDeclaresAuthSessionBridge(requires: readonly unknown[] | null | undefined): boolean {
  if (!Array.isArray(requires)) return false;
  const expected = IAuthSessionBridgeToken.name;
  return requires.some((entry) => {
    if (typeof entry !== 'string') return false;
    return parseRequiresEntry(entry).tokenName === expected;
  });
}

/**
 * 提取当前登录用户的认证信息
 */
function resolveAuthContext(req: Request): {
  actorId: string;
  userId?: string;
  username?: string;
  role: string;
  permissions?: string[];
  isAuthenticated: boolean;
} {
  const actorId = getActorId(req);
  let token = getCookieToken(req);

  // 也支持从 Authorization: Bearer <token> 提取
  if (!token && req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }

  if (!token) {
    return {
      actorId,
      role: 'anonymous',
      isAuthenticated: false,
    };
  }

  const session = getValidSession(token);
  if (!session) {
    return {
      actorId: 'anonymous',
      role: 'anonymous',
      isAuthenticated: false,
    };
  }

  // Issue #226：管理员判定统一走会话角色唯一真源（与 requireAuth / getActorId 同口径），
  // 去掉 username==='admin' / userId==='usr_admin' 这类硬编码身份兜底。
  const userRole = resolveSessionRole(session);

  return {
    actorId,
    userId: session.userId,
    username: session.username,
    role: userRole,
    permissions: session.permissions,
    isAuthenticated: true,
  };
}

/**
 * 插件 RESTful API 统一网关处理器
 */
export async function pluginApiGatewayMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const rawPluginId = req.params.pluginId;
  const capturedSubPath = (req.params as Record<string, string | undefined>)[0] || '';

  // 1. 系统保留动作避让检查：如果子路径是保留管理动作（含 snapshots/:snapshotId），交由后续核心路由处理
  if (RESERVED_ACTIONS.has(capturedSubPath) || capturedSubPath.startsWith('snapshots/')) {
    return next();
  }

  const pluginHost = kernelContainer.pluginHost;
  if (!pluginHost) {
    res.status(503).json({ success: false, error: 'Plugin system is not initialized' });
    return;
  }

  // 2. F-2：多段 manifest.id（`@scope/name`）重组。
  //
  // 只有当单段 pluginId 解析不到任何插件时才尝试（fast path 不受影响）。
  // 命中后修正 pluginId 与子路径，后续的鉴权规则匹配、限流键、派发
  // 全部基于修正后的值。
  let pluginId = rawPluginId;
  let rawSubPath = capturedSubPath;
  if (!pluginHost.getPluginManifest(pluginId)) {
    const resolved = resolveScopedPluginId(pluginHost, `${rawPluginId}/${capturedSubPath}`);
    if (resolved) {
      pluginId = resolved.manifestId;
      rawSubPath = resolved.subPath;
    }
  }

  // 3. 路径归一化与遍历攻击拦截 (Path Traversal Protection)
  if (rawSubPath.includes('..') || rawSubPath.toLowerCase().includes('%2e%2e')) {
    res.status(400).json({ success: false, error: 'Path traversal attempt detected' });
    return;
  }
  const normalizedSubPath = path.posix.normalize('/' + rawSubPath);
  if (normalizedSubPath.includes('..')) {
    res.status(400).json({ success: false, error: 'Path traversal attempt detected' });
    return;
  }

  // 4. 插件状态与合法性检查
  const resolvedUuid = pluginHost.resolvePluginUuid(pluginId);
  const manifest = pluginHost.getPluginManifest(pluginId);

  // 4. Payload 体积硬限制检查（防超大请求体 OOM）
  const contentLength = parseInt(req.headers['content-length'] || '0', 10);
  if (contentLength > MAX_PAYLOAD_BYTES) {
    res.status(413).json({
      success: false,
      error: `Payload too large. Maximum allowed size is ${MAX_PAYLOAD_BYTES / 1024}KB`,
    });
    return;
  }

  // 5. 提取身份上下文
  const auth = resolveAuthContext(req);

  // 6. 前置安全与 RBAC 规则匹配
  const method = req.method.toUpperCase();
  const manifestRoutes = manifest?.api?.routes || [];

  // 在 Manifest 中查找是否有匹配该请求的方法与路径的规则
  let matchedRule: (typeof manifestRoutes)[0] | undefined;
  for (const r of manifestRoutes) {
    if (r.method.toUpperCase() === method) {
      const compiled = compileRoutePattern(r.path);
      if (compiled.regex.test(normalizedSubPath)) {
        matchedRule = r;
        break;
      }
    }
  }

  // 6.1 鉴权守卫。
  // manifest 的 auth:false 只是「申请公开」，不能单独放行。
  // 匿名访问还要求管理员已把同一 method + path 写入 plugin_public_routes。
  let publicApproved = false;
  if (matchedRule?.auth === false) {
    publicApproved = isPublicRouteApproved(
      kernelContainer.db,
      [pluginId, resolvedUuid].filter((key): key is string => typeof key === 'string' && key.length > 0),
      matchedRule.method,
      matchedRule.path,
    );
  }
  const requiresAuth = !publicApproved;
  if (requiresAuth && !auth.isAuthenticated) {
    res.status(401).json({ success: false, error: 'Authentication required' });
    return;
  }

  // 6.1.1 Issue IL0WSX：用户作用域守卫。
  // 已认证且非管理员的教师若个人停用了该插件，其 REST 网关调用一律 403。
  // 管理员批准的 public 路由（匿名）本就公开，不受影响；学生按 D2 本期不变。
  // 网关未经过 requireAuth，req.session 不存在，故由 resolveAuthContext 构造 requester。
  if (auth.isAuthenticated && auth.role !== 'administrator' && resolvedUuid) {
    const requester: ScopeRequester = {
      isAdmin: false,
      isTeacher: auth.role === 'teacher',
      userId: auth.userId,
    };
    const denial = checkPluginEffectiveForRequester(requester, resolvedUuid);
    if (denial !== true) {
      res.status(denial.status).json({ success: false, code: denial.code, error: denial.error });
      return;
    }
  }

  // 6.2 角色白名单守卫（RBAC）
  if (matchedRule?.roles && matchedRule.roles.length > 0) {
    const isSuperAdmin = auth.role === 'administrator';
    const hasRole = matchedRule.roles.includes(auth.role);
    if (!isSuperAdmin && !hasRole) {
      res.status(403).json({
        success: false,
        error: `Forbidden. Required roles: ${matchedRule.roles.join(', ')}`,
      });
      return;
    }
  }

  // 7. 速率限制守卫（Rate Limiter 防刷防 DoS）
  //
  // 分桶键优先用**登录身份**而不是客户端 IP：教室里的学生机共享同一个出口
  // IP，按 IP 分桶会让「一个学生的插件轮询」把「全班学生的插件轮询」和
  // 「插件网关的其它调用」一起限掉（实测 14 客户端 × 3s 轮询即稳定 429）。
  // 按登录身份分桶后，每个客户端独享预算；未登录请求回落到 IP，防刷不被削弱。
  const clientIp = req.ip || req.socket?.remoteAddress || 'unknown-ip';
  const identityKey = auth.isAuthenticated
    ? `u:${String(auth.userId || auth.username || auth.actorId).slice(0, 64)}`
    : `ip:${clientIp}`;
  const rateLimitKey = `${identityKey}:${resolvedUuid || pluginId}:${method}:${normalizedSubPath}`;
  const windowMs = matchedRule?.rateLimit?.windowMs ?? 60 * 1000;
  const maxRequests = matchedRule?.rateLimit?.max ?? 120; // 默认单个端点每分钟最多 120 次请求

  if (!rateLimiter.consume(rateLimitKey, maxRequests, windowMs)) {
    res.setHeader('Retry-After', Math.ceil(windowMs / 1000).toString());
    res.status(429).json({
      success: false,
      error: 'Too many requests, please slow down',
    });
    return;
  }

  // 8. 组装安全的只读 PluginApiRequest DTO
  const safeHeaders: Record<string, string> = {};
  const ALLOWED_REQUEST_HEADERS = ['content-type', 'accept', 'user-agent', 'x-request-id', 'accept-language'];
  for (const h of ALLOWED_REQUEST_HEADERS) {
    const val = req.headers[h];
    if (typeof val === 'string') {
      safeHeaders[h] = val;
    }
  }

  const reqDto: PluginApiRequest = {
    method,
    path: normalizedSubPath,
    params: {}, // 由 PluginHttpRouter 在内部根据路由模板动态补全
    query: req.query as Record<string, string | string[]>,
    headers: safeHeaders,
    body: req.body,
    ip: clientIp,
    actor: {
      actorId: auth.actorId,
      userId: auth.userId,
      username: auth.username,
      role: auth.role,
      permissions: auth.permissions,
    },
  };

  // 9. 判断是否为 SSE 流式路由
  type RouteRuleExtras = {
    streaming?: boolean;
    rateLimit?: { maxConcurrentStreams?: number };
  };
  const matchedExtras = matchedRule as RouteRuleExtras | undefined;
  const isStream =
    matchedExtras?.streaming === true ||
    pluginHost.isStreamRoute(pluginId, method, normalizedSubPath) ||
    (req.headers.accept?.includes('text/event-stream') &&
      pluginHost.isStreamRoute(pluginId, method, normalizedSubPath));

  if (isStream) {
    // 9.1 并发流数量配额检查（防慢速长连接 DoS 耗尽套接字与文件描述符）
    const maxIp = matchedExtras?.rateLimit?.maxConcurrentStreams ?? 5;
    const acquireRes = streamConnectionTracker.tryAcquire(clientIp, resolvedUuid || pluginId, maxIp, 50);
    if (!acquireRes.success) {
      res.status(429).json({
        success: false,
        error: acquireRes.reason,
      });
      return;
    }

    // 9.2 写入标准 SSE 响应头并刷新
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    let streamEnded = false;
    const closeListeners = new Set<() => void>();

    const releaseResource = () => {
      if (!streamEnded) {
        streamEnded = true;
        streamConnectionTracker.release(clientIp, resolvedUuid || pluginId);
      }
    };

    res.on('close', () => {
      releaseResource();
      for (const cb of closeListeners) {
        try {
          cb();
        } catch (e) {
          console.error('[PluginApiGateway] Error in stream onClose listener:', e);
        }
      }
    });

    const streamResponse: PluginStreamResponse = {
      get isClosed() {
        if (streamEnded || res.writableEnded || res.destroyed) return true;
        if (res.socket && !res.socket.writable) return true;
        return false;
      },
      write(data: string | Record<string, unknown>, event?: string, id?: string): boolean {
        if (this.isClosed) return false;
        let sse = '';
        if (id) sse += `id: ${id}\n`;
        if (event) sse += `event: ${event}\n`;
        const text = typeof data === 'object' ? JSON.stringify(data) : String(data);
        const lines = text.split('\n');
        for (const line of lines) {
          sse += `data: ${line}\n`;
        }
        sse += '\n';
        return res.write(sse);
      },
      end() {
        if (streamEnded) return;
        releaseResource();
        res.end();
      },
      error(err: Error | string) {
        if (this.isClosed) return;
        const msg = err instanceof Error ? err.message : String(err);
        res.write(`event: error\ndata: ${JSON.stringify({ error: msg })}\n\n`);
        this.end();
      },
      onClose(callback: () => void) {
        if (this.isClosed) {
          try {
            callback();
          } catch {}
        } else {
          closeListeners.add(callback);
        }
      },
    };

    try {
      await pluginHost.dispatchHttpStream(pluginId, reqDto, streamResponse);
    } catch (err) {
      console.error(`[PluginApiGateway] Stream dispatch error for ${method} ${req.originalUrl}:`, err);
      if (!streamResponse.isClosed) {
        streamResponse.error(err instanceof Error ? err : String(err));
      }
    }
    return;
  }

  // 10. 普通 RESTful 派发请求并等待响应（带 5000ms 超时熔断守卫）
  try {
    const viewer = lessonViewerFromRequest(req);
    const response: PluginApiResponse = viewer
      ? await runWithLessonViewer(viewer, () => pluginHost.dispatchHttpRequest(pluginId, reqDto, 5000))
      : await pluginHost.dispatchHttpRequest(pluginId, reqDto, 5000);

    // 10. 响应安全清洗与返回
    const status =
      typeof response.status === 'number' && response.status >= 100 && response.status <= 599 ? response.status : 200;

    // SEC-LTI-AUTH: 仅当 requires 去掉版本后缀后与会话桥 Token 全等时，才允许网关注入会话 Cookie
    const allowsSessionBridge = manifestDeclaresAuthSessionBridge(manifest?.requires);

    if (
      allowsSessionBridge &&
      response.sessionToken &&
      typeof response.sessionToken === 'string' &&
      response.sessionToken.startsWith('token_')
    ) {
      const isSecure =
        req.secure ||
        req.headers['x-forwarded-proto'] === 'https' ||
        (process.env.NODE_ENV === 'production' && process.env.ENABLE_HTTPS === 'true');
      const secureFlag = isSecure ? '; Secure' : '';
      const sameSite = isSecure ? 'SameSite=None' : 'SameSite=Lax';
      res.setHeader(
        'Set-Cookie',
        `edu_os_token=${response.sessionToken}; Path=/; HttpOnly; ${sameSite}; Max-Age=604800${secureFlag}`,
      );
    } else if (response.sessionToken && !allowsSessionBridge) {
      console.warn(
        `[PluginApiGateway:SECURITY] Plugin '${pluginId}' attempted to return sessionToken without declaring IAuthSessionBridgeService in manifest.requires. Cookie rejected.`,
      );
    }

    // 清洗响应 Header（剔除高危头）
    if (response.headers && typeof response.headers === 'object') {
      for (const [k, v] of Object.entries(response.headers)) {
        const lowerKey = k.toLowerCase();
        if (!FORBIDDEN_RESPONSE_HEADERS.has(lowerKey)) {
          res.setHeader(k, v);
        }
      }
    }

    if (res.getHeader('content-type') === undefined && response.body !== undefined && response.body !== null) {
      res.setHeader('content-type', 'application/json; charset=utf-8');
    }

    res.status(status).send(response.body !== undefined ? response.body : '');
  } catch (err) {
    const errObj = err as { name?: string; message?: string } | null;
    if (errObj?.name === 'GatewayTimeoutError' || errObj?.message?.includes('timed out')) {
      res.status(504).json({ success: false, error: 'Gateway Timeout: Plugin did not respond in time' });
      return;
    }
    console.error(`[PluginApiGateway] Error handling ${method} ${req.originalUrl}:`, err);
    sendSafeError(res, err);
  }
}
