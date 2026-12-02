/**
 * 课件桥接策略（自动提交 / 网络范围）读取。
 *
 * 策略是课件行的元数据，只有管理员可改；默认值一律收紧：
 * - auto_submit_policy = 'off'：课件必须显式声明才允许自动提交；
 * - network_policy = 'self'：课件文档 connect-src 默认不含外网。
 *
 * 存量课件升级后同样落到收紧默认值，老行为需用
 * `scripts/backfill-courseware-policies.mjs` 显式恢复。
 * 列缺失（迁移未完成的旧库）按默认值处理，避免启动顺序改变行为。
 */
import type Database from 'better-sqlite3';

export type CoursewareAutoSubmitPolicy = 'on' | 'off';
export type CoursewareNetworkPolicy = 'self' | 'https';

export const DEFAULT_COURSEWARE_AUTO_SUBMIT_POLICY: CoursewareAutoSubmitPolicy = 'off';
export const DEFAULT_COURSEWARE_NETWORK_POLICY: CoursewareNetworkPolicy = 'self';

export interface CoursewarePolicyRow {
  auto_submit_policy?: string | null;
  network_policy?: string | null;
}

export interface CoursewarePolicy {
  /** 命中的课件 id；查不到时为调用方传入的标识（内联课件首次直出尚未登记） */
  coursewareId: string;
  autoSubmit: CoursewareAutoSubmitPolicy;
  network: CoursewareNetworkPolicy;
  /** 库中原始值；NULL / 非法值表示沿用默认（供管理界面标注来源） */
  storedAutoSubmit: CoursewareAutoSubmitPolicy | null;
  storedNetwork: CoursewareNetworkPolicy | null;
}

function parseAutoSubmit(raw: string | null | undefined): CoursewareAutoSubmitPolicy | null {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'on' || normalized === 'off') return normalized;
  return null;
}

function parseNetwork(raw: string | null | undefined): CoursewareNetworkPolicy | null {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'self' || normalized === 'https') return normalized;
  return null;
}

/** 从课件行（或缺失行）解析策略，不做数据库访问。 */
export function resolveCoursewarePolicyFromRow(
  coursewareId: string,
  row?: CoursewarePolicyRow | null,
): CoursewarePolicy {
  const storedAutoSubmit = parseAutoSubmit(row?.auto_submit_policy);
  const storedNetwork = parseNetwork(row?.network_policy);
  return {
    coursewareId,
    autoSubmit: storedAutoSubmit ?? DEFAULT_COURSEWARE_AUTO_SUBMIT_POLICY,
    network: storedNetwork ?? DEFAULT_COURSEWARE_NETWORK_POLICY,
    storedAutoSubmit,
    storedNetwork,
  };
}

/** 按课件 id 或 uuid 读取策略；查不到行或列缺失时返回收紧默认值。 */
export function resolveCoursewarePolicy(db: Database.Database, coursewareIdOrUuid: string): CoursewarePolicy {
  const key = typeof coursewareIdOrUuid === 'string' ? coursewareIdOrUuid.trim() : '';
  if (!key) return resolveCoursewarePolicyFromRow('', null);
  try {
    const row = db
      .prepare('SELECT id, auto_submit_policy, network_policy FROM courseware WHERE id = ? OR uuid = ? LIMIT 1')
      .get(key, key) as (CoursewarePolicyRow & { id?: string }) | undefined;
    if (!row?.id) return resolveCoursewarePolicyFromRow(key, null);
    return resolveCoursewarePolicyFromRow(row.id, row);
  } catch {
    return resolveCoursewarePolicyFromRow(key, null);
  }
}
