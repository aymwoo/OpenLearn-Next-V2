import Database from 'better-sqlite3';
import path from 'path';
import os from 'os';
import { mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { writeFileSync } from 'fs';
import bcrypt from 'bcryptjs';
import { loadMigrationsFromDirectory, runMigrations, getDefaultMigrationsDir } from './migrator.js';
import { assertSchemaMatchesGolden, warnSchemaExtraTables } from './schema-golden.js';
import { applyStartupDataMigrations } from './class-passcode-crypto.js';
import { purgeExpiredEvents } from './event-retention.js';
import { purgeAllExpiredData } from './retention-policy.js';
import { encryptStoredPlaintextApiKeys, logEncryptionKeyStartupWarning } from '../di/api-key-crypto.js';
import { ensureSecureFile, secureDatabaseFiles } from './secure-files.js';

const BCRYPT_ROUNDS = 10;

/** 使用 bcrypt 哈希密码 */
export function hashPassword(pwd: string): string {
  return bcrypt.hashSync(pwd, BCRYPT_ROUNDS);
}

const SEED_PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** 生成不含易混字符、且同时含字母与数字的初始口令。 */
export function generateUnambiguousPassword(length = 20): string {
  const size = Math.max(12, length);
  const bytes = crypto.randomBytes(size);
  let out = '';
  for (let i = 0; i < size; i++) out += SEED_PASSWORD_ALPHABET[bytes[i] % SEED_PASSWORD_ALPHABET.length];
  if (!/[A-Za-z]/.test(out) || !/[0-9]/.test(out)) {
    return `${out.slice(0, size - 2)}a7`;
  }
  return out;
}

export interface SeedCredential {
  password: string;
  mustChange: boolean;
  generated: boolean;
  /** 口令来源，仅用于决定启动日志的文案（不参与鉴权判定）。 */
  source: 'playwright' | 'env' | 'vitest' | 'default' | 'random';
}

/**
 * 初始口令模式。
 *
 * - `default`（默认）：口令即用户名（`admin`/`admin`、`teacher`/`teacher`），首次登录强制改密。
 * - `random`：每个实例生成 20 位随机口令并写入 `storage/bootstrap-credentials.txt`。
 *
 * 默认值从 `random` 改成 `default` 的原因：自托管场景下随机口令几乎不可达 ——
 * 文件落在容器卷/`OPENLEARN_DATA_DIR` 里，用户装在 NAS、群晖、宝塔面板上时既找不到路径、
 * 也拿不到启动日志，最后只能删库重来。可预期的初始口令 + 强制改密门（改密前除改密/登出
 * 外全部接口 403）在「能登录」与「不能拿默认口令干坏事」之间取了平衡。
 * 仍想要旧行为的部署设置 `OPENLEARN_SEED_PASSWORD_MODE=random` 即可。
 */
export type SeedPasswordMode = 'default' | 'random';

/** 解析 `OPENLEARN_SEED_PASSWORD_MODE`；无法识别的值回落到 `default`（由 env 校验负责报错）。 */
export function resolveSeedPasswordMode(env: NodeJS.ProcessEnv = process.env): SeedPasswordMode {
  return env.OPENLEARN_SEED_PASSWORD_MODE?.trim().toLowerCase() === 'random' ? 'random' : 'default';
}

/**
 * 种子口令。
 * - allowWellKnown：仅测试运行器（PLAYWRIGHT_TEST）保留与用户名相同的口令。
 * - 显式环境变量：使用调用方提供的值；若仍等于用户名，则必须改密。
 * - vitest 兜底：单元测试用固定非默认口令，避免污染默认口令相关断言。
 * - 否则按 `mode` 取默认口令（口令=用户名）或随机口令；两者都要求首次登录后修改。
 */
export function resolveSeedCredential(
  username: string,
  options?: {
    envValue?: string | null;
    allowWellKnown?: boolean;
    vitestFallback?: boolean;
    mode?: SeedPasswordMode;
  },
): SeedCredential {
  if (options?.allowWellKnown) {
    return { password: username, mustChange: false, generated: false, source: 'playwright' };
  }
  const envValue = options?.envValue?.trim();
  if (envValue) {
    return { password: envValue, mustChange: envValue === username, generated: false, source: 'env' };
  }
  if (options?.vitestFallback) {
    return { password: `Vitest-${username}-NotDefault9`, mustChange: false, generated: false, source: 'vitest' };
  }
  const mode = options?.mode ?? resolveSeedPasswordMode();
  if (mode === 'random') {
    return { password: generateUnambiguousPassword(20), mustChange: true, generated: true, source: 'random' };
  }
  return { password: username, mustChange: true, generated: false, source: 'default' };
}

/**
 * 种子口令文件目录。与 server/utils/paths.ts 的 getStorageDir() 使用同一套优先级，
 * 避免容器把库挂在一处、口令文件却写到进程工作目录的另一个卷。
 */
export function resolveBootstrapCredentialDir(): string {
  if (process.env.OPENLEARN_DATA_DIR?.trim()) {
    return path.join(path.resolve(process.env.OPENLEARN_DATA_DIR.trim()), 'storage');
  }
  if (process.env.OPENLEARN_DB_PATH?.trim()) {
    return path.join(path.dirname(path.resolve(process.env.OPENLEARN_DB_PATH.trim())), 'storage');
  }
  return path.join(process.cwd(), 'storage');
}

function persistGeneratedSeedCredentials(lines: string[]): void {
  const banner =
    '[SECURITY] 已生成种子账号初始口令（首次登录后必须修改，明文只写这一次）：\n' +
    lines.map((line) => `  ${line}`).join('\n');
  console.warn(banner);
  const filePath = path.join(resolveBootstrapCredentialDir(), 'bootstrap-credentials.txt');
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${lines.join('\n')}\n`, { mode: 0o600 });
    console.warn(`[SECURITY] 初始口令已写入 ${filePath}（权限 600）。登录后请修改并删除该文件。`);
  } catch (err) {
    console.warn(`[SECURITY] 无法写入 ${filePath}，请从上方日志抄录初始口令。`, err);
  }
}

/** 默认口令（口令 = 用户名）的启动提示：明说账号口令，并说清改密前什么也做不了。 */
function logDefaultSeedCredentials(usernames: string[]): void {
  console.warn(
    '[SECURITY] 首次启动已创建种子账号，初始口令 = 用户名（首次登录后必须修改）：\n' +
      usernames.map((name) => `  ${name} / ${name}`).join('\n') +
      '\n  改密前，除「改密 / 登出」以外的所有接口都会被拒绝（403 FORBIDDEN_DEFAULT_PASSWORD）。' +
      '\n  如需随机初始口令，设置 OPENLEARN_SEED_PASSWORD_MODE=random 后重建数据库。',
  );
}

/** 验证密码（支持 bcrypt 和旧 SHA-256 双模式） */
export function verifyPassword(pwd: string, storedHash: string): { valid: boolean; needsUpgrade: boolean } {
  // bcrypt 哈希以 $2a$ / $2b$ / $2y$ 开头
  if (storedHash.startsWith('$2')) {
    return { valid: bcrypt.compareSync(pwd, storedHash), needsUpgrade: false };
  }
  // 旧 SHA-256 哈希
  const sha256Hash = crypto.createHash('sha256').update(pwd).digest('hex');
  if (sha256Hash === storedHash) {
    return { valid: true, needsUpgrade: true };
  }
  return { valid: false, needsUpgrade: false };
}

// Use import.meta.url directly — it's available at module scope in tsx ESM.
let dbPath: string;
// ⚠️ 顺序有意义：`VITEST` 必须优先于 `OPENLEARN_DB_PATH`（Issue #194）。
//
// 本地开发机的 `.env` 会声明 `OPENLEARN_DB_PATH=<repo>/packages/core/db/educational_os.db`，
// 而 `dotenv` 不覆写已存在的 env 键 —— 因此只要进程里有人先调过 `dotenv.config()`
// （`server.ts` 就会）或开发者自己 `export` 过它，原先“环境变量优先”的顺序会把
// **测试数据写进真实开发库**（高危审批拦截产生的 `pending_commands` 死项就是由此而来）。
// 测试进程里不该有任何理由去写真实数据目录，所以 `VITEST` 无条件胜出。
if (process.env.VITEST) {
  // 文件名同时带 `VITEST_POOL_ID` 与 `process.pid` —— **进程级唯一**。
  //
  // 为什么不能只用 pool id：pool id 会被 Vitest 跨进程世代复用（旧 worker 退出后
  // 新 worker 取得同一个 id），两个世代共享同一个库文件就会同时跑迁移，
  // 实测报 `UNIQUE constraint failed: _migrations.name`。带上 pid 后每个进程一份库，
  // **既不用“启动时删除”，也就没有删除与使用之间的竞态**；跨 run 天然归零。
  //
  // 残留文件（旧 pid 的库）由 `vitest.setup.ts` 的清洁逻辑按小时粗粒度收回，
  // 不会无限堆积。
  const poolId = process.env.VITEST_POOL_ID || '1';
  const testDbDir = path.join(os.tmpdir(), 'openlearn_test_dbs');
  mkdirSync(testDbDir, { recursive: true });
  dbPath = path.join(testDbDir, `openlearn_test_${poolId}_${process.pid}.db`);
} else if (process.env.OPENLEARN_DB_PATH) {
  dbPath = process.env.OPENLEARN_DB_PATH;
  mkdirSync(path.dirname(dbPath), { recursive: true });
} else {
  if (typeof __dirname !== 'undefined') {
    dbPath = path.join(__dirname, 'educational_os.db');
  } else {
    try {
      if (typeof import.meta !== 'undefined' && import.meta.url) {
        const __filename = fileURLToPath(import.meta.url);
        const __dir = path.dirname(__filename);
        dbPath = path.join(__dir, 'educational_os.db');
      } else {
        dbPath = path.resolve(process.cwd(), 'packages/core/db/educational_os.db');
      }
    } catch {
      dbPath = path.resolve(process.cwd(), 'packages/core/db/educational_os.db');
    }
  }
}

/** 配置主写连接 Pragma 性能参数（WAL 模式、64MB 缓存、5s 超时重试、内存临时存储） */
export function applyPragmas(instance: Database.Database): void {
  instance.pragma('journal_mode = WAL');
  instance.pragma('synchronous = NORMAL');
  instance.pragma('foreign_keys = ON');
  instance.pragma('busy_timeout = 5000');
  instance.pragma('cache_size = -64000'); // 64MB 专用缓存页
  instance.pragma('temp_store = MEMORY'); // 临时表与排序在内存中执行
  try {
    instance.pragma('mmap_size = 268435456'); // 256MB 内存映射 I/O
  } catch {
    // 忽略受限环境下的 mmap 异常
  }
}

/** 配置只读连接 Pragma 参数 */
export function applyReadPragmas(instance: Database.Database): void {
  instance.pragma('query_only = ON');
  instance.pragma('busy_timeout = 5000');
  instance.pragma('cache_size = -32000'); // 32MB 只读缓存
  instance.pragma('temp_store = MEMORY');
  try {
    instance.pragma('mmap_size = 268435456');
  } catch {
    // 忽略受限环境下的 mmap 异常
  }
}

export function getDbPath(): string {
  return dbPath;
}

/**
 * 端到端开关的两个字面量。与种子口令处的判断一致：
 * Playwright 配置写 `1`，历史调用也可能写 `true`。
 */
function isPlaywrightTestFlag(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}

/**
 * 生产进程不得带着 PLAYWRIGHT_TEST 启动。
 *
 * 该变量会跳过默认口令门禁，并放宽登录、写入和 AI 限流。注释要求生产环境不要设置，
 * 但此前启动路径只读取它、不拒绝它。这里在迁移和监听之前抛出，进程不会进入服务。
 *
 * 只在 NODE_ENV 精确等于 `production` 时拒绝。未设置 NODE_ENV 的容器保持原行为，
 * 避免把开发或测试进程误判为生产。Vitest（NODE_ENV=test）和 Playwright 开发服务器不受影响。
 */
export function assertPlaywrightTestNotInProduction(): void {
  if (process.env.NODE_ENV !== 'production') return;
  if (!isPlaywrightTestFlag(process.env.PLAYWRIGHT_TEST)) return;
  const message =
    '[SECURITY] FATAL: NODE_ENV=production 时禁止设置 PLAYWRIGHT_TEST=1 或 true。' +
    '该变量会关闭默认口令门禁并放宽限流。请从生产环境的 .env 与 PM2 ecosystem 中删除 PLAYWRIGHT_TEST 后重启。';
  console.error(message);
  throw new Error(message);
}

/**
 * 打包后的入口会先执行依赖初始化，再执行 server 里的 dotenv.config()。
 * 因此模块求值时进程环境里可能还没有 .env。nextTick 排在入口同步体之后、
 * startServer 第一次 await 恢复之前，监听尚未开始。
 * 测试运行器会自己改环境变量，不在这里登记延迟复查，避免误伤 Vitest。
 */
export function armPlaywrightProductionRecheck(): void {
  process.nextTick(() => {
    try {
      assertPlaywrightTestNotInProduction();
    } catch {
      process.exit(1);
    }
  });
}

/**
 * 基于 migrations/ 目录执行全量版本化迁移，并播种必要的初始超级管理员和默认提供商数据。
 * 这是数据库结构创建与升级的单一真实来源 (SSOT)。
 */
export function initializeDatabase(instance: Database.Database): void {
  assertPlaywrightTestNotInProduction();
  try {
    const migrationsDir = getDefaultMigrationsDir();
    const migrations = loadMigrationsFromDirectory(migrationsDir);
    if (migrations.length === 0) {
      throw new Error(`[DB SSOT] FATAL: 迁移目录 ${migrationsDir} 里没有 .sql 文件。拒绝在没有 schema 的库上启动。`);
    }
    runMigrations(instance, migrations, { strictLedger: true });
    // 结构终检（VITEST 下降级为告警：测试库可能被个别用例改出特殊形态）
    if (process.env.VITEST) {
      try {
        assertSchemaMatchesGolden(instance, migrationsDir);
      } catch (err) {
        console.warn('[SchemaGolden] 测试环境结构终检未通过（忽略）：', err instanceof Error ? err.message : err);
      }
    } else {
      assertSchemaMatchesGolden(instance, migrationsDir);
    }
    // P5-6：多余表只告警、不阻断（插件私有表与 _ 前缀已在实现里排除）。
    warnSchemaExtraTables(instance, migrationsDir);
    applyStartupDataMigrations(instance);
    // 结构迁移完成、对外提供解密之前：把历史明文 API Key 密封。
    // 逐行提交，崩溃后下次启动会补上剩余明文。
    const apiKeyMigration = encryptStoredPlaintextApiKeys(instance);
    if (apiKeyMigration.updated > 0) {
      console.log(
        `[Migration] 已加密 ${apiKeyMigration.updated} 条仍为明文的 AI Provider API Key（跳过已是密文 ${apiKeyMigration.skipped} 条）`,
      );
    }
    if (!process.env.VITEST) logEncryptionKeyStartupWarning();
    console.log(`[DB SSOT] 迁移已就绪（${migrations.length} 个文件，目录 ${migrationsDir}）`);
  } catch (err) {
    console.error('[DB SSOT] FATAL: 数据库迁移失败，进程将退出，不会在半迁移的库上提供服务。');
    console.error(err);
    throw err;
  }

  // 种子数据：管理员与教师。
  // 初始口令默认等于用户名（admin/admin、teacher/teacher），首次登录强制改密；
  // PLAYWRIGHT_TEST 下同样等于用户名但不强制改密（供既有端到端套件登录）。
  try {
    const countObj = instance.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    const allowWellKnown = isPlaywrightTestFlag(process.env.PLAYWRIGHT_TEST);
    const vitestFallback = Boolean(process.env.VITEST) && !allowWellKnown;
    const seedMode = resolveSeedPasswordMode();
    if (countObj && countObj.cnt === 0) {
      const adminCred = resolveSeedCredential('admin', {
        envValue: process.env.OPENLEARN_ADMIN_PASSWORD,
        allowWellKnown,
        vitestFallback,
        mode: seedMode,
      });
      const teacherCred = resolveSeedCredential('teacher', {
        envValue: process.env.OPENLEARN_TEACHER_PASSWORD,
        allowWellKnown,
        vitestFallback,
        mode: seedMode,
      });
      const insertStmt = instance.prepare(
        'INSERT INTO users (id, username, password_hash, role, name, created_at, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      insertStmt.run(
        'usr_admin',
        'admin',
        hashPassword(adminCred.password),
        'administrator',
        'System Admin',
        Date.now(),
        adminCred.mustChange ? 1 : 0,
      );
      insertStmt.run(
        'usr_teacher',
        'teacher',
        hashPassword(teacherCred.password),
        'teacher',
        'Regular Teacher',
        Date.now(),
        teacherCred.mustChange ? 1 : 0,
      );
      const generated: string[] = [];
      if (adminCred.generated) generated.push(`admin ${adminCred.password}`);
      if (teacherCred.generated) generated.push(`teacher ${teacherCred.password}`);
      if (generated.length > 0) persistGeneratedSeedCredentials(generated);
      const defaulted: string[] = [];
      if (adminCred.source === 'default') defaulted.push('admin');
      if (teacherCred.source === 'default') defaulted.push('teacher');
      if (defaulted.length > 0) logDefaultSeedCredentials(defaulted);
    } else {
      // 已有库：把仍是默认口令的种子账号补打改密标（老版本升级上来的库可能缺这个标记）。
      // PLAYWRIGHT_TEST 豁免 —— 端到端套件就是拿 admin/admin 登录的。
      const seeded = allowWellKnown
        ? []
        : (instance
            .prepare('SELECT id, username, password_hash FROM users WHERE username IN (?, ?)')
            .all('admin', 'teacher') as { id: string; username: string; password_hash: string }[]);
      for (const user of seeded) {
        if (!verifyPassword(user.username, user.password_hash).valid) continue;
        instance.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(user.id);
        console.warn(`[SECURITY] 账号 ${user.username} 仍是众所周知的默认口令。登录后只能改密或登出，直到密码被修改。`);
      }
    }
  } catch (e) {
    console.error('[DB SSOT] FATAL: 种子账号写入失败，拒绝启动。', e);
    throw e;
  }

  // 种子数据：默认 AI Providers
  try {
    const countObj = instance.prepare('SELECT COUNT(*) as cnt FROM ai_providers').get() as { cnt: number };
    if (countObj && countObj.cnt === 0) {
      const insertStmt = instance.prepare(
        'INSERT INTO ai_providers (id, name, api_url, api_key, model_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      insertStmt.run(
        'prov_deepseek',
        'Deepseek',
        'https://api.deepseek.com/v1',
        '',
        'deepseek-chat',
        Date.now(),
        Date.now(),
      );
      insertStmt.run(
        'prov_minimax',
        'Minimax',
        'https://api.minimax.chat/v1',
        '',
        'abab6.5-chat',
        Date.now(),
        Date.now(),
      );
    }
  } catch (e) {
    console.error('Failed to seed default AI Providers:', e);
  }

  // 数据按多类别保留策略在启动时自动执行清理（0 表示禁用）。
  try {
    purgeAllExpiredData(instance);
  } catch (err) {
    console.error('[DB SSOT] 数据保留期自动清理异常:', err);
  }
}

export function createDatabase(customPath?: string): Database.Database {
  const targetPath = customPath || dbPath;
  mkdirSync(path.dirname(targetPath), { recursive: true });
  // 先以 0600 把文件「造出来」，再交给 better-sqlite3 打开 ——
  // 否则 SQLite 按默认 umask 创建，落在 644（全局可读，审计 P1-2）。
  ensureSecureFile(targetPath);
  const instance = new Database(targetPath);
  applyPragmas(instance);
  // WAL 模式下的 -wal / -shm 侧车与主库等价（内含全量学生数据），一并收紧。
  secureDatabaseFiles(targetPath);
  initializeDatabase(instance);
  secureDatabaseFiles(targetPath);
  return instance;
}

export * from './backup-manager.js';
export * from './migrator.js';
// 注意：`secure-files` 是内部实现细节，**不**再导出 —— 它一旦进入 core 的公共面，
// 就会被 @openlearn/plugin-sdk 的声明打包器收进 generated.d.ts，在那里以
// 「已定义未使用」的形态触发 ESLint 告警（棘轮上限不容许）。

// 主库在**打开前**就以 0600 落盘：better-sqlite3 按默认 umask 创建会落在 644
// （全局可读 = 全量学生数据暴露，审计 P1-2）。
//
// ⚠️ 这里刻意写成**顶层语句**而不是塞进 `db` 的初始化表达式：SDK 声明生成器
// （packages/plugin-sdk/generate-dts.mjs）的闭包会跟随「入口导出符号的声明节点里
// 引用到的每个标识符」，把 helper 写进 `db` 的初始化式就会把它们拖进
// generated.d.ts —— 那里它们是「已定义未使用」的形态，直接顶破 ESLint 告警棘轮。
ensureSecureFile(dbPath);

export const db = new Database(dbPath);

// 应用高并发 WAL 与性能优化 Pragma
applyPragmas(db);
// WAL / SHM 侧车与主库等价（内含未 checkpoint 的学生数据），一并收紧。
secureDatabaseFiles(dbPath);

// 基于 migrations/ 执行单一来源数据库初始化
initializeDatabase(db);

// 迁移会写入数据 → WAL / SHM 侧车此时才真正出现，再收一次。
secureDatabaseFiles(dbPath);

// 入口的 dotenv / NODE_ENV 回落发生在本模块求值之后，这里再查一次，仍在 listen 之前。
if (!process.env.VITEST) {
  armPlaywrightProductionRecheck();
}

console.log('Database initialized at', dbPath);

// ============================================================================
// 读写分离连接池与并发 I/O 隔离设施 (P1-1 / Issue #410)
// ============================================================================

export type ReadQueryPriority = 'normal' | 'heavy';

export interface ReadPoolOptions {
  size?: number;
  reserveHeavyRatio?: number;
}

export interface PoolConnectionItem {
  id: number;
  conn: Database.Database;
  inUse: boolean;
  lane: 'general' | 'heavy';
  borrowCount: number;
  totalDurationMs: number;
  lastBorrowedAt: number;
}

export interface ReadPoolMetrics {
  capacity: number;
  currentSize: number;
  activeBorrows: number;
  totalBorrows: number;
  totalBorrowTimeMs: number;
  avgBorrowDurationMs: number;
  generalConnections: number;
  heavyConnections: number;
  connections: Array<{
    id: number;
    open: boolean;
    inUse: boolean;
    lane: 'general' | 'heavy';
    borrowCount: number;
    totalDurationMs: number;
    avgDurationMs: number;
  }>;
}

export class ReadConnectionPool {
  private pool: PoolConnectionItem[] = [];
  private readonly targetPath: string;
  private readonly poolSize: number;
  private readonly heavyCount: number;
  private nextConnId = 1;
  private totalBorrowsCount = 0;
  private totalBorrowDurationMs = 0;

  constructor(targetPath: string, options?: ReadPoolOptions) {
    this.targetPath = targetPath;
    const cpuCount = typeof os.cpus === 'function' ? os.cpus().length : 2;
    // 自适应 CPU 核心数：至少 4 连接，根据 0.75 核配比，上限 16
    const autoSize = Math.min(16, Math.max(4, Math.floor((cpuCount || 2) * 0.75)));
    let envSize: number | undefined;
    if (process.env.OPENLEARN_READ_POOL_SIZE) {
      const parsed = parseInt(process.env.OPENLEARN_READ_POOL_SIZE, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        envSize = Math.min(32, Math.max(1, parsed));
      }
    }
    this.poolSize = options?.size ?? envSize ?? autoSize;
    // 重型慢查连接隔离：池容量 >= 4 时，按 reserveHeavyRatio 保留 1~4 个连接作为 heavy lane
    if (this.poolSize >= 4) {
      const ratio = options?.reserveHeavyRatio ?? 0.25;
      this.heavyCount = Math.max(1, Math.min(4, Math.floor(this.poolSize * ratio)));
    } else {
      this.heavyCount = 0;
    }
  }

  private createConnection(lane: 'general' | 'heavy'): PoolConnectionItem | null {
    try {
      const conn = new Database(this.targetPath, { readonly: true, fileMustExist: true });
      applyReadPragmas(conn);
      const item: PoolConnectionItem = {
        id: this.nextConnId++,
        conn,
        inUse: false,
        lane,
        borrowCount: 0,
        totalDurationMs: 0,
        lastBorrowedAt: 0,
      };
      this.pool.push(item);
      return item;
    } catch {
      return null;
    }
  }

  private pickItem(priority: ReadQueryPriority): PoolConnectionItem | null {
    const targetLane: 'general' | 'heavy' = priority === 'heavy' && this.heavyCount > 0 ? 'heavy' : 'general';

    // 1. 扩容阶段：若池未满，优先按泳道配比创建新连接
    if (this.pool.length < this.poolSize) {
      const currentHeavy = this.pool.filter((i) => i.lane === 'heavy').length;
      let desiredLane: 'general' | 'heavy' = 'general';
      if (
        targetLane === 'heavy' ||
        (currentHeavy < this.heavyCount && this.poolSize - this.pool.length <= this.heavyCount - currentHeavy)
      ) {
        desiredLane = 'heavy';
      }
      const created = this.createConnection(desiredLane);
      if (created) return created;
    }

    // 2. 存量活跃连接
    const active = this.pool.filter((i) => i.conn.open);
    if (active.length === 0) {
      return this.createConnection('general');
    }

    // 3. 优先选择同泳道中空闲（inUse = false）的连接
    const laneCandidates = active.filter((i) => i.lane === targetLane);
    const idleLane = laneCandidates.find((i) => !i.inUse);
    if (idleLane) return idleLane;

    // 4. 若为普通查询且同泳道全忙，尝试借用空闲的 heavy 连接（跨泳道弹性互补）
    if (targetLane === 'general') {
      const idleHeavy = active.find((i) => i.lane === 'heavy' && !i.inUse);
      if (idleHeavy) return idleHeavy;
    }

    // 5. 若全忙，使用同泳道内借用计数最少（Least-Loaded）的连接
    const searchPool = laneCandidates.length > 0 ? laneCandidates : active;
    let leastLoaded = searchPool[0];
    for (let k = 1; k < searchPool.length; k++) {
      if (searchPool[k].borrowCount < leastLoaded.borrowCount) {
        leastLoaded = searchPool[k];
      }
    }
    return leastLoaded;
  }

  /** 获取只读数据库连接实例（基于轮询与空闲优先复用池化连接，支持指定 priority 分级借用） */
  public getConnection(options?: { priority?: ReadQueryPriority }): Database.Database {
    const priority = options?.priority ?? 'normal';
    const item = this.pickItem(priority);
    if (!item) {
      // 如果文件未就绪或受限，优雅回退到主连接
      return db;
    }
    item.borrowCount++;
    item.lastBorrowedAt = Date.now();
    this.totalBorrowsCount++;
    return item.conn;
  }

  /**
   * 基于生命周期作用域借用连接，执行完毕自动释放并记录执行延迟与指标
   */
  public withConnection<T>(fn: (conn: Database.Database) => T, options?: { priority?: ReadQueryPriority }): T {
    const priority = options?.priority ?? 'normal';
    const item = this.pickItem(priority);
    const conn = item ? item.conn : db;
    if (item) {
      item.inUse = true;
      item.borrowCount++;
      item.lastBorrowedAt = Date.now();
      this.totalBorrowsCount++;
    }

    const start = performance.now();
    try {
      return fn(conn);
    } finally {
      const duration = performance.now() - start;
      if (item) {
        item.inUse = false;
        item.totalDurationMs += duration;
      }
      this.totalBorrowDurationMs += duration;
    }
  }

  /**
   * 异步连接借用封装
   */
  public async withConnectionAsync<T>(
    fn: (conn: Database.Database) => Promise<T>,
    options?: { priority?: ReadQueryPriority },
  ): Promise<T> {
    const priority = options?.priority ?? 'normal';
    const item = this.pickItem(priority);
    const conn = item ? item.conn : db;
    if (item) {
      item.inUse = true;
      item.borrowCount++;
      item.lastBorrowedAt = Date.now();
      this.totalBorrowsCount++;
    }

    const start = performance.now();
    try {
      return await fn(conn);
    } finally {
      const duration = performance.now() - start;
      if (item) {
        item.inUse = false;
        item.totalDurationMs += duration;
      }
      this.totalBorrowDurationMs += duration;
    }
  }

  /** 获取只读连接池运行指标 */
  public getMetrics(): ReadPoolMetrics {
    const openItems = this.pool.filter((i) => i.conn.open);
    const activeBorrows = openItems.filter((i) => i.inUse).length;
    const avgDuration = this.totalBorrowsCount > 0 ? this.totalBorrowDurationMs / this.totalBorrowsCount : 0;

    return {
      capacity: this.poolSize,
      currentSize: openItems.length,
      activeBorrows,
      totalBorrows: this.totalBorrowsCount,
      totalBorrowTimeMs: Math.round(this.totalBorrowDurationMs * 100) / 100,
      avgBorrowDurationMs: Math.round(avgDuration * 100) / 100,
      generalConnections: openItems.filter((i) => i.lane === 'general').length,
      heavyConnections: openItems.filter((i) => i.lane === 'heavy').length,
      connections: this.pool.map((i) => ({
        id: i.id,
        open: i.conn.open,
        inUse: i.inUse,
        lane: i.lane,
        borrowCount: i.borrowCount,
        totalDurationMs: Math.round(i.totalDurationMs * 100) / 100,
        avgDurationMs: i.borrowCount > 0 ? Math.round((i.totalDurationMs / i.borrowCount) * 100) / 100 : 0,
      })),
    };
  }

  /** 重置连接池观测指标 */
  public resetMetrics(): void {
    this.totalBorrowsCount = 0;
    this.totalBorrowDurationMs = 0;
    for (const item of this.pool) {
      item.borrowCount = 0;
      item.totalDurationMs = 0;
    }
  }

  /** 关闭池内所有只读连接 */
  public closeAll(): void {
    for (const item of this.pool) {
      try {
        if (item.conn.open) item.conn.close();
      } catch {
        // 忽略关闭异常
      }
    }
    this.pool = [];
  }

  /** 当前活跃连接数 */
  public get size(): number {
    return this.pool.filter((i) => i.conn.open).length;
  }

  /** 连接池容量 */
  public get capacity(): number {
    return this.poolSize;
  }

  /** 当前处于借用中的连接数 */
  public get activeBorrows(): number {
    return this.pool.filter((i) => i.conn.open && i.inUse).length;
  }

  /** 累计借用次数 */
  public get totalBorrows(): number {
    return this.totalBorrowsCount;
  }
}

/** 全局只读连接池单例 */
export const readPool = new ReadConnectionPool(dbPath);

/**
 * 获取只读数据库连接（从连接池分配）
 * 适合用于只读查询，避免占用主写连接的排他句柄
 */
export function getReadDb(options?: { priority?: ReadQueryPriority }): Database.Database {
  return readPool.getConnection(options);
}

/**
 * 快速执行只读查询（返回列表），无锁并发不阻塞写事务
 */
export function queryRead<T = unknown>(sql: string, ...params: unknown[]): T[] {
  return readPool.withConnection(
    (conn) => conn.prepare(sql).all(...(params as (string | number | bigint | null)[])) as T[],
  );
}

/**
 * 快速执行只读单行查询
 */
export function queryReadOne<T = unknown>(sql: string, ...params: unknown[]): T | undefined {
  return readPool.withConnection(
    (conn) => conn.prepare(sql).get(...(params as (string | number | bigint | null)[])) as T | undefined,
  );
}

/**
 * 在慢查专用泳道执行重型只读查询，避免占用高频轻量点查连接
 */
export function queryReadHeavy<T = unknown>(sql: string, ...params: unknown[]): T[] {
  return readPool.withConnection(
    (conn) => conn.prepare(sql).all(...(params as (string | number | bigint | null)[])) as T[],
    { priority: 'heavy' },
  );
}

/**
 * 在慢查专用泳道执行重型单行只读查询
 */
export function queryReadOneHeavy<T = unknown>(sql: string, ...params: unknown[]): T | undefined {
  return readPool.withConnection(
    (conn) => conn.prepare(sql).get(...(params as (string | number | bigint | null)[])) as T | undefined,
    { priority: 'heavy' },
  );
}

export type CheckpointMode = 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE';

export interface CheckpointResult {
  busy: number;
  log: number;
  checkpointed: number;
}

/**
 * 手动或定期触发 WAL 日志刷盘（Checkpoint）
 * @param mode 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE'
 */
export function checkpoint(mode: CheckpointMode = 'PASSIVE'): CheckpointResult {
  try {
    const res = db.pragma(`wal_checkpoint(${mode})`) as any[];
    if (Array.isArray(res) && res.length > 0) {
      return {
        busy: res[0].busy ?? 0,
        log: res[0].log ?? 0,
        checkpointed: res[0].checkpointed ?? 0,
      };
    }
    return { busy: 0, log: 0, checkpointed: 0 };
  } catch {
    return { busy: 1, log: -1, checkpointed: -1 };
  }
}

/**
 * 安全关闭所有连接并对 WAL 文件执行归约截断
 */
export function closeDatabase(): void {
  try {
    checkpoint('TRUNCATE');
  } catch {
    // 忽略异常
  }
  readPool.closeAll();
  if (db.open) {
    db.close();
  }
}

/**
 * 大批量写操作微批切片执行器（Micro-batching）
 * 自动将大事务拆分成小批次事务并在批次间让出 Node.js 事件循环（setImmediate），
 * 防止持续占用排他写锁导致其他读写请求超时以及 Socket.IO 心跳卡顿。
 */
export async function batchExecute<T, R = void>(
  items: T[],
  batchSize: number,
  handler: (batch: T[]) => R,
  delayMs = 0,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const tx = db.transaction(() => handler(chunk));
    results.push(tx());
    if (i + batchSize < items.length) {
      await new Promise<void>((resolve) => {
        if (delayMs > 0) {
          setTimeout(resolve, delayMs);
        } else {
          setImmediate(resolve);
        }
      });
    }
  }
  return results;
}

// 生产环境下挂载退出时优雅刷盘
if (!process.env.VITEST) {
  process.once('exit', () => {
    try {
      closeDatabase();
    } catch {}
  });
}

export {
  purgeAllExpiredData,
  purgeExpiredEvents,
  purgeExpiredAttendance,
  purgeExpiredPendingCommands,
  purgeExpiredNotifications,
  purgeExpiredRollcalls,
  purgeExpiredSessions,
  resolveRetentionDecision,
  DEFAULT_RETENTION_DAYS,
} from './retention-policy.js';
