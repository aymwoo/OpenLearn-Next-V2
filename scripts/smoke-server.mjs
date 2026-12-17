#!/usr/bin/env node
/**
 * 启动冒烟脚本（P0-2）。
 *
 * 目的：用**可重复、零副作用**的方式回答一个问题 ——「这份代码现在还能起来吗」。
 * 它不写入开发库、不占用固定端口、不依赖人工 Ctrl+C：
 *
 *   1. 建一个临时数据目录，数据库 / 上传 / 日志 / 备份全部指向它；
 *   2. 用随机空闲端口启动 `tsx server.ts`（dev）或 `dist/server.cjs`（dist）；
 *   3. 轮询 `/health/ready`，超过上限即失败；
 *   4. 校验 `/health` 的存活响应结构；
 *   5. SIGTERM 优雅退出，并检查退出码。
 *
 * 失败时打印启动日志尾部，便于在 CI 里直接看到「为什么没起来」。
 *
 * 用法：
 *   node scripts/smoke-server.mjs                 # dev（tsx server.ts）
 *   node scripts/smoke-server.mjs --target=dist   # 生产产物（需先 pnpm build）
 *   node scripts/smoke-server.mjs --timeout=60000 --keep
 *
 * 退出码：0 = 冒烟通过；1 = 启动失败 / 就绪超时 / 优雅退出失败。
 *
 * 环境变量透传：CI 通过 `ROUTE_SCOPE_ENFORCE=true` 让「未声明数据范围的路由」
 * 直接阻止启动 —— 本脚本不自作主张覆盖，保证冒烟验证的就是真实启动策略。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TIMEOUT_MS = 60000;
const SHUTDOWN_TIMEOUT_MS = 15000;
const LOG_TAIL_LINES = 80;

function parseArgs(argv) {
  const options = { target: 'dev', timeoutMs: DEFAULT_TIMEOUT_MS, keep: false, verbose: false };
  for (const arg of argv) {
    if (arg === '--keep') options.keep = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg.startsWith('--target=')) options.target = arg.slice('--target='.length).trim();
    else if (arg.startsWith('--timeout=')) {
      const value = Number(arg.slice('--timeout='.length));
      if (!Number.isFinite(value) || value <= 0) throw new Error(`--timeout 需要正整数毫秒，收到「${arg}」`);
      options.timeoutMs = value;
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/smoke-server.mjs [--target=dev|dist] [--timeout=60000] [--keep] [--verbose]');
      process.exit(0);
    } else {
      throw new Error(`未知参数「${arg}」（--help 查看用法）`);
    }
  }
  if (options.target !== 'dev' && options.target !== 'dist') {
    throw new Error(`--target 只支持 dev / dist，收到「${options.target}」`);
  }
  return options;
}

/** 让操作系统分配一个空闲端口，避免与开发中的 9000 或并行 job 冲突。 */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close(() => (port ? resolve(port) : reject(new Error('无法获取空闲端口'))));
    });
  });
}

function httpGetJson(port, pathname, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathname, timeout: timeoutMs }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        let body = null;
        try {
          body = raw ? JSON.parse(raw) : null;
        } catch {
          body = raw;
        }
        resolve({ status: res.statusCode, body });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${pathname} 请求超时`)));
    req.on('error', reject);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 固定长度的日志环形缓冲：既能完整打印失败尾部，也不会被超长日志撑爆内存。 */
function createLogBuffer(maxLines) {
  const lines = [];
  let pending = '';
  const push = (chunk) => {
    pending += chunk;
    const parts = pending.split('\n');
    pending = parts.pop() ?? '';
    for (const line of parts) {
      lines.push(line);
      if (lines.length > maxLines) lines.shift();
    }
  };
  return {
    push,
    tail(count = maxLines) {
      const all = pending ? [...lines, pending] : lines;
      return all.slice(-count).join('\n');
    },
  };
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve(child.exitCode);
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(null);
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openlearn-smoke-'));
  const dataDir = path.join(tempDir, 'data');
  const port = await getFreePort();

  const env = {
    ...process.env,
    NODE_ENV: options.target === 'dist' ? 'production' : 'development',
    HOST: '127.0.0.1',
    PORT: String(port),
    OPENLEARN_DATA_DIR: dataDir,
    OPENLEARN_DB_PATH: path.join(dataDir, 'smoke.db'),
    LOG_DIR: path.join(tempDir, 'logs'),
    BACKUP_DIR: path.join(tempDir, 'backups'),
    BACKUP_SCHEDULE: 'off',
    OPEN_BROWSER: 'false',
    DISABLE_HMR: 'true',
  };
  // 测试进程专用变量会改写数据库路径（VITEST 优先级最高），冒烟不能继承它们。
  delete env.VITEST;
  delete env.VITEST_POOL_ID;

  const command =
    options.target === 'dist'
      ? [process.execPath, ['dist/server.cjs']]
      : [process.execPath, [path.join('node_modules', 'tsx', 'dist', 'cli.mjs'), 'server.ts']];

  if (options.target === 'dist' && !fs.existsSync(path.join(ROOT, 'dist', 'server.cjs'))) {
    throw new Error('未找到 dist/server.cjs：请先执行 pnpm build，或改用 --target=dev');
  }

  console.log(`[smoke] target=${options.target} port=${port} data=${dataDir}`);
  if (env.ROUTE_SCOPE_ENFORCE === 'true') console.log('[smoke] ROUTE_SCOPE_ENFORCE=true（路由数据范围审计为强制模式）');

  const log = createLogBuffer(400);
  const child = spawn(command[0], command[1], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    log.push(chunk);
    if (options.verbose) process.stdout.write(chunk);
  });
  child.stderr.on('data', (chunk) => {
    log.push(chunk);
    if (options.verbose) process.stderr.write(chunk);
  });
  let spawnError = null;
  child.on('error', (error) => {
    spawnError = error;
    log.push(`[spawn] ${error.message}`);
  });

  let failed = false;
  try {
    const deadline = Date.now() + options.timeoutMs;
    let readiness = null;
    while (Date.now() < deadline) {
      if (spawnError) {
        throw new Error(`无法启动服务进程：${spawnError.message}`);
      }
      if (child.exitCode !== null) {
        throw new Error(`服务进程在就绪前退出（code=${child.exitCode}）`);
      }
      try {
        const response = await httpGetJson(port, '/health/ready');
        if (response.status === 200) {
          readiness = response.body;
          break;
        }
      } catch {
        // 进程还在启动 / 端口还没监听：继续轮询。
      }
      await sleep(300);
    }
    if (!readiness) {
      throw new Error(`等待 /health/ready 超时（${options.timeoutMs}ms）`);
    }
    if (readiness.status !== 'ready') {
      throw new Error(`/health/ready 返回 ${JSON.stringify(readiness)}，期望 status=ready`);
    }

    const liveness = await httpGetJson(port, '/health');
    if (liveness.status !== 200) {
      throw new Error(`/health 返回 HTTP ${liveness.status}`);
    }
    if (!liveness.body || liveness.body.status !== 'ok' || typeof liveness.body.version !== 'string') {
      throw new Error(`/health 响应结构不符合预期：${JSON.stringify(liveness.body)}`);
    }
    console.log(`[smoke] 就绪：/health/ready=ready，/health=ok（version ${liveness.body.version}）`);

    child.kill('SIGTERM');
    const exitCode = await waitForExit(child, SHUTDOWN_TIMEOUT_MS);
    if (exitCode === null) {
      throw new Error(`SIGTERM 后 ${SHUTDOWN_TIMEOUT_MS}ms 内未退出，已强制结束`);
    }
    if (exitCode !== 0) {
      throw new Error(`优雅退出返回非零退出码 ${exitCode}`);
    }
    console.log('[smoke] 优雅退出成功（code=0）');
  } catch (error) {
    failed = true;
    console.error(`[smoke] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    console.error(`[smoke] 启动日志尾部（最后 ${LOG_TAIL_LINES} 行）：`);
    console.error(log.tail(LOG_TAIL_LINES) || '（无输出）');
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await waitForExit(child, 3000);
    }
    if (options.keep || failed) {
      console.error(`[smoke] 临时目录保留：${tempDir}`);
    } else {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`[smoke] FATAL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
