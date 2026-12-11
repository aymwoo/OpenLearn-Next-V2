/**
 * dev 下由 Vite 直接处理的模块请求路径。
 *
 * 与 `request-observability` 的 DEV_QUIET_PREFIXES 保持同一组前缀：
 * 这些路径正常时由 Vite 返回 200（访问日志静默），但 transform / 依赖解析失败时
 * 必须能被识别出来，不能再被当成普通的路由 404。
 */
export const DEV_MODULE_PREFIXES = ['/@vite/', '/@fs/', '/@id/', '/src/', '/node_modules/', '/.vite-cache/'] as const;

/** 是否为 dev 模块请求（忽略查询串）。 */
export function isDevModuleRequestPath(rawUrl: string): boolean {
  const pathname = rawUrl.split('?')[0] ?? '';
  return DEV_MODULE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * 去掉 Vite 的请求装饰（`?t=123`、`?import`），只保留模块路径本身。
 * 其他有语义的查询（如 `?raw`、`?url`）原样保留。
 */
export function normalizeDevModuleUrl(rawUrl: string): string {
  const [pathname = '', query = ''] = rawUrl.split('?');
  const kept = query
    .split('&')
    .filter((part) => part.length > 0 && !part.startsWith('t=') && part !== 'import' && !part.startsWith('import='));
  return kept.length > 0 ? `${pathname}?${kept.join('&')}` : pathname;
}
