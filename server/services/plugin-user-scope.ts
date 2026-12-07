/**
 * 插件个人作用域：会话身份解析 + 可见性判定 + 命令归属解析
 * （Issue IL0WSX / F-0028）。
 *
 * 这里是服务端唯一的判定边界：前端过滤只影响体验，列表 / contributions /
 * 命令派发 / 插件 API 网关四处都必须经本模块按会话身份校验。
 *
 * 决策（与 Issue 对齐后的默认值）：
 * - D1 作用域 = 教师本人（user），不做 class；
 * - D2 学生端本期不变：仍按全局 active 生效，不读个人偏好；
 * - D3 管理员恒等于全局，不受个人开关影响（避免把自己锁在门外）；
 * - D4 缺行 = 继承全局，升级后零行为变化。
 *
 * ⚠️ 绝不能用 capability 串区分教师与管理员：`CapabilityGuard` 的 teacher
 * 兜底表包含 `plugin:*`。边界只能由「路由 scope + 本模块的会话角色与归属校验」承担。
 */

import type { Request } from 'express';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import {
  getUserPluginScope,
  isPluginEffective,
  listUserPluginScopes,
  type UserPluginScope,
} from '../../packages/core/plugin-host/user-scope.js';
import { pluginIdFromCommandType } from '../../packages/core/observability/plugin-metrics.js';
import { isAdministrator, isTeacher, type AccessSession } from './class-access.js';

export interface ScopeRequester {
  isAdmin: boolean;
  isTeacher: boolean;
  /** 只从会话取，绝不接受 body / query 传入。 */
  userId?: string;
}

export interface ScopeDenial {
  status: 403;
  code: 'PLUGIN_NOT_ENABLED_FOR_USER';
  error: string;
}

/** 列表端点批量投影用的字段组合。 */
export interface PluginScopeProjection {
  globalStatus: string;
  /** `null` = 没有个人偏好行（继承全局）。 */
  userEnabled: boolean | null;
  effective: boolean;
}

export function scopeRequesterFromRequest(req: Request): ScopeRequester {
  const session = (req as Request & { session?: AccessSession }).session;
  return {
    isAdmin: isAdministrator(session),
    isTeacher: isTeacher(session),
    userId: typeof session?.userId === 'string' && session.userId ? session.userId : undefined,
  };
}

/** 一次查询取出当前教师的全部偏好；管理员 / 学生返回空表（不读个人偏好）。 */
export function readUserScopeMapForRequest(req: Request): Map<string, boolean> {
  const requester = scopeRequesterFromRequest(req);
  if (!requester.isTeacher || !requester.userId) return new Map();
  return listUserPluginScopes(kernelContainer.db, requester.userId);
}

/** 全局状态取 DB 单一真相源（个人开关不改动 `plugins.status`）。 */
export function getGlobalPluginStatus(pluginId: string): string | undefined {
  const row = kernelContainer.db.prepare('SELECT status FROM plugins WHERE id = ?').get(pluginId) as
    { status: string } | undefined;
  return row?.status;
}

export function projectPluginScope(
  requester: ScopeRequester,
  pluginId: string,
  globalStatus: string,
  scopeMap?: ReadonlyMap<string, boolean>,
): PluginScopeProjection {
  if (!requester.isTeacher || !requester.userId) {
    // 管理员（D3）与学生（D2）都不读个人偏好，缺行即全局。
    return { globalStatus, userEnabled: null, effective: globalStatus === 'active' };
  }
  const known = scopeMap?.has(pluginId)
    ? (scopeMap.get(pluginId) as boolean)
    : getUserPluginScope(kernelContainer.db, pluginId, requester.userId);
  return {
    globalStatus,
    userEnabled: known === undefined ? null : known,
    effective: isPluginEffective(globalStatus, known as UserPluginScope),
  };
}

/** 给定请求者身份，某插件是否生效。 */
export function isPluginEffectiveForRequester(
  requester: ScopeRequester,
  pluginId: string,
  globalStatus: string | undefined = getGlobalPluginStatus(pluginId),
): boolean {
  // 个人作用域守卫只负责「全局已启用但个人停用」这一种拒绝。
  // 全局状态缺失或非 active 由生命周期/404/RBAC 等既有门禁处理，
  // 此处不抢先返回 403，避免改变这些路径原有的错误契约。
  if (globalStatus !== 'active') return true;
  return projectPluginScope(requester, pluginId, globalStatus).effective;
}

/** 会话身份下某插件是否生效（用于已挂 requireAuth 的路由）。 */
export function isPluginEffectiveForRequest(req: Request, pluginId: string, globalStatus?: string): boolean {
  return isPluginEffectiveForRequester(scopeRequesterFromRequest(req), pluginId, globalStatus);
}

/**
 * 命令派发 / 沙箱命令 / API 网关共用的强制守卫。
 * 通过返回 `true`，拒绝返回结构化的 403（前端可按 code 分支）。
 */
export function checkPluginEffectiveForRequester(
  requester: ScopeRequester,
  pluginId: string,
  globalStatus?: string,
): true | ScopeDenial {
  if (isPluginEffectiveForRequester(requester, pluginId, globalStatus)) return true;
  return {
    status: 403,
    code: 'PLUGIN_NOT_ENABLED_FOR_USER',
    error: 'Plugin is disabled for the current user. Enable it in "My Plugins" to use it.',
  };
}

export function checkPluginEffectiveForRequest(
  req: Request,
  pluginId: string,
  globalStatus?: string,
): true | ScopeDenial {
  return checkPluginEffectiveForRequester(scopeRequesterFromRequest(req), pluginId, globalStatus);
}

/**
 * 从命令类型反查所属插件的 DB UUID。
 *
 * 只有「看起来像插件命名空间」（含 `/` `@` `_` `-`）才尝试归属，避免把
 * `lesson.*` / `classroom.*` 这类内核命令误判为插件命令而误拒（fail-open for core）。
 * `pluginIdFromCommandType()` 带 60s 缓存，故再用 `findByManifestId` 做一次新鲜兜底；
 * 解析不到真实插件时返回 `undefined`，调用方按「无法归属」保持现状。
 */
export function resolveOwningPluginId(commandType: string | undefined | null): string | undefined {
  if (!commandType || typeof commandType !== 'string') return undefined;
  const dot = commandType.indexOf('.');
  if (dot <= 0) return undefined;
  const namespace = commandType.slice(0, dot);
  if (!namespace || !/[\\/@_-]/.test(namespace)) return undefined;

  const host = kernelContainer.pluginHost;
  const metricId = pluginIdFromCommandType(commandType);
  const candidate = metricId ?? (host.findByManifestId(namespace) ? namespace : undefined);
  if (!candidate) return undefined;

  const uuid = host.resolvePluginUuid(candidate);
  return host.getPluginManifest(uuid) ? uuid : undefined;
}
