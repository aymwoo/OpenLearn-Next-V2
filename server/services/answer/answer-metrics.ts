/**
 * 统一答题通道 · 进程内指标（阶段 3）。
 *
 * 仓库没有引入 Prometheus 客户端，`/metrics` 用的是 `packages/core/observability/metrics.ts`
 * 的进程内计数器。答题通道的指标只在管理端健康检查里聚合展示，避免把
 * `server/*` 的依赖反向注入 `packages/core`。
 *
 * - `answer_shadow_diff_total{source,kind}`：对账差异（按差异类型拆分）；
 * - `answer_event_publish_total{type}`：`answer.*` 事件发布次数。
 *
 * 所有记录函数都不抛错：指标发生在写路径与对账热路径上，不能影响业务。
 */

const shadowDiffCounters = new Map<string, number>();
const eventPublishCounters = new Map<string, number>();

function bump(map: Map<string, number>, key: string, count = 1): void {
  if (!Number.isFinite(count) || count <= 0) return;
  map.set(key, (map.get(key) ?? 0) + count);
}

function snapshot(map: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

export function recordAnswerShadowDiff(source: string, kind: string, count = 1): void {
  bump(shadowDiffCounters, `${source}|${kind}`, count);
}

export function recordAnswerEventPublished(type: string, count = 1): void {
  bump(eventPublishCounters, type, count);
}

export interface AnswerChannelMetricsSnapshot {
  /** `answer_shadow_diff_total{source,kind}`，key 形如 `poll|value_mismatch`。 */
  readonly shadowDiffTotal: Record<string, number>;
  /** `answer_event_publish_total{type}`。 */
  readonly eventPublishTotal: Record<string, number>;
}

export function snapshotAnswerChannelMetrics(): AnswerChannelMetricsSnapshot {
  return {
    shadowDiffTotal: snapshot(shadowDiffCounters),
    eventPublishTotal: snapshot(eventPublishCounters),
  };
}

/** 仅测试使用：清空所有计数。 */
export function resetAnswerChannelMetricsForTests(): void {
  shadowDiffCounters.clear();
  eventPublishCounters.clear();
}
