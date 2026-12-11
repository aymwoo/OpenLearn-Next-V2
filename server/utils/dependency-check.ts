/**
 * dev 启动依赖自检（Issue IL1XYX）。
 *
 * 典型场景：拉到一条新增依赖的提交但没有 `pnpm install`，dev server 能起来，
 * 直到浏览器请求到那个模块才在 Vite 终端里报一句 `Failed to resolve import`。
 * 这里在启动时做一次轻量检查，把缺失清单直接写进启动日志（WARN，不阻塞启动）。
 *
 * 只查 `dependencies` / `devDependencies` 的一层目录是否存在，不做版本校验：
 * pnpm / npm / yarn 都会把直接依赖放到 `node_modules/<name>`（scoped 包两段），
 * 足够覆盖「依赖没装」这一类环境问题。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { logger } from '../../packages/core/observability/logger.js';

export interface DependencyManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export interface DependencyCheckOptions {
  /** 仓库根目录，默认 `process.cwd()`。 */
  rootDir?: string;
}

function readManifest(rootDir: string): DependencyManifest | null {
  try {
    return JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf-8')) as DependencyManifest;
  } catch {
    return null;
  }
}

/** 合并声明依赖并去重排序，便于稳定输出与测试断言。 */
export function collectDeclaredDependencies(manifest: DependencyManifest): string[] {
  return [
    ...new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})]),
  ].sort();
}

export function findMissingDependencies(options: DependencyCheckOptions = {}): string[] {
  const rootDir = options.rootDir ?? process.cwd();
  const manifest = readManifest(rootDir);
  if (!manifest) return [];
  return collectDeclaredDependencies(manifest).filter(
    (name) => !existsSync(path.join(rootDir, 'node_modules', ...name.split('/'))),
  );
}

export function reportMissingDependencies(options: DependencyCheckOptions = {}): string[] {
  const missing = findMissingDependencies(options);
  if (missing.length > 0) {
    logger.warn(
      {
        count: missing.length,
        missing,
        hint: '检测到 package.json 已声明但 node_modules 中不存在的依赖，请先运行 pnpm install',
      },
      'startup.dependencies_missing',
    );
  }
  return missing;
}
