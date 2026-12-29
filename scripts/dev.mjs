#!/usr/bin/env node
/**
 * 本地一键启动（按端拆分）：
 *   pnpm dev:api  → 检查配置 → 应用数据库迁移 → 构建 API → 启动 API（默认 3001）
 *   pnpm dev:web  → 检查配置 → 启动 Web（next dev，默认 3000）
 * 用法：pnpm dev:api / pnpm dev:web，分别开两个终端；Ctrl+C 停止。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_ENV = path.join(ROOT, 'apps', 'api', '.env');
const WEB_ENV = path.join(ROOT, 'apps', 'web', '.env.local');
const target = process.argv[2];

function fail(message) {
  console.error(`\n[dev] ${message}`);
  process.exit(1);
}

function readEnvValue(file, key) {
  if (!existsSync(file)) return '';
  const match = readFileSync(file, 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm'));
  return match ? match[1].trim().replace(/^["']|["']$/g, '') : '';
}

function isListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (result) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(800);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function runStep(title, command, args) {
  console.log(`\n[dev] ${title}…`);
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env: process.env });
  if (result.status !== 0) fail(`步骤失败：${title}（${command} ${args.join(' ')}）`);
}

function pipeWithPrefix(stream, label, out) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) out.write(`[${label}] ${line}\n`);
  });
  stream.on('end', () => {
    if (buffer) out.write(`[${label}] ${buffer}\n`);
  });
}

let stopping = false;
let child = null;

function stop(exitCode) {
  if (stopping) return;
  stopping = true;
  if (child && child.exitCode === null) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        /* 进程已退出 */
      }
    }
  }
  setTimeout(() => {
    if (child && child.exitCode === null) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* 进程已退出 */
      }
    }
    process.exit(exitCode);
  }, 1500).unref();
}

function launch(label, args) {
  const proc = spawn('pnpm', args, {
    cwd: ROOT,
    env: process.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  pipeWithPrefix(proc.stdout, label, process.stdout);
  pipeWithPrefix(proc.stderr, label, process.stderr);
  proc.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`\n[dev] ${label} 已退出（${signal ?? code}）`);
    process.exit(code ?? 1);
  });
  process.on('SIGINT', () => {
    console.log(`\n[dev] 收到中断，正在停止 ${label}…`);
    stop(0);
  });
  process.on('SIGTERM', () => stop(0));
  return proc;
}

async function waitForUrl(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stopping) return false;
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      /* 尚未就绪，继续轮询 */
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

async function startApi() {
  if (!existsSync(API_ENV)) fail('缺少 apps/api/.env，请先执行 cp apps/api/.env.example apps/api/.env 并填写配置');
  const apiPort = Number(process.env.API_PORT || readEnvValue(API_ENV, 'API_PORT') || 3001);
  if (await isListening(apiPort)) fail(`API 端口 ${apiPort} 已被占用，请先停止占用进程（lsof -iTCP:${apiPort} -sTCP:LISTEN -n -P）`);

  runStep('应用数据库迁移', 'pnpm', ['--filter', '@omnilife/api', 'exec', 'prisma', 'migrate', 'deploy']);
  runStep('构建 API', 'pnpm', ['--filter', '@omnilife/api', 'build']);

  console.log('\n[dev] 启动 API…');
  child = launch('api', ['--filter', '@omnilife/api', 'start']);
  if (!(await waitForUrl(`http://127.0.0.1:${apiPort}/api/health`, 30000))) {
    if (!stopping) stop(1);
    return;
  }
  console.log('\n==============================================================');
  console.log(`[dev] API 已启动：http://127.0.0.1:${apiPort}（健康检查 /api/health 通过）`);
  console.log('[dev] 按 Ctrl+C 停止 API。');
  console.log('==============================================================\n');
}

async function startWeb() {
  if (!existsSync(WEB_ENV)) fail('缺少 apps/web/.env.local，请先执行 cp apps/web/.env.example apps/web/.env.local 并填写配置');
  const webPort = Number(process.env.PORT || 3000);
  const appOrigin = process.env.APP_ORIGIN || readEnvValue(WEB_ENV, 'APP_ORIGIN') || `http://localhost:${webPort}`;
  if (await isListening(webPort)) fail(`Web 端口 ${webPort} 已被占用，请先停止占用进程（lsof -iTCP:${webPort} -sTCP:LISTEN -n -P）`);

  // next dev 与 next build / E2E 共用 apps/web/.next：生产构建标记（BUILD_ID）存在时先清理，
  // 避免 dev 在混合产物上启动报 `Cannot find module './xxx.js'`（踩坑台账 #10）。
  // 先原子改名再删除：重命名失败时原目录不变，下次仍可重试；残留临时目录不影响 dev 启动。
  const nextDir = path.join(ROOT, 'apps', 'web', '.next');
  if (existsSync(path.join(nextDir, 'BUILD_ID'))) {
    console.log('\n[dev] 检测到生产构建产物（apps/web/.next/BUILD_ID），清理后启动开发服务器…');
    const staleDir = `${nextDir}.stale-${process.pid}`;
    try {
      renameSync(nextDir, staleDir);
    } catch (error) {
      fail(`无法清理 apps/web/.next（${error instanceof Error ? error.message : String(error)}），请手动删除后重试`);
    }
    try {
      rmSync(staleDir, { recursive: true, force: true });
    } catch {
      console.warn(`[dev] 旧构建产物未能完全删除（${staleDir}），可稍后手动清理`);
    }
  }

  console.log('\n[dev] 构建共享包并启动 Web（next dev）…');
  runStep('构建共享包', 'pnpm', ['--filter', '@omnilife/shared', 'build']);
  child = launch('web', ['--filter', '@omnilife/web', 'exec', 'next', 'dev', '-p', String(webPort)]);
  if (!(await waitForUrl(`http://127.0.0.1:${webPort}/login`, 60000))) {
    if (!stopping) stop(1);
    return;
  }
  console.log('\n==============================================================');
  console.log(`[dev] Web 已启动：${appOrigin}（Web 端口 ${webPort}）`);
  console.log('[dev] 按 Ctrl+C 停止 Web。');
  console.log('==============================================================\n');
}

if (target === 'api') {
  startApi().catch((error) => fail(error instanceof Error ? error.message : String(error)));
} else if (target === 'web') {
  startWeb().catch((error) => fail(error instanceof Error ? error.message : String(error)));
} else {
  console.error('用法：node scripts/dev.mjs <api|web>（推荐使用 pnpm dev:api / pnpm dev:web）');
  process.exit(2);
}
