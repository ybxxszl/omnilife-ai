// 端到端 / 浏览器旅程用例（J-001）：启动真实 API 与 Web（Next.js），经同源 rewrite 验证未登录跳转、登录、首页、登出与 Origin 校验。
// 需要可用的 PostgreSQL：通过 TEST_DATABASE_URL 指定（默认 postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test）。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webDir, '../..');
const apiDir = path.join(repoRoot, 'apps', 'api');
const dbUrl =
  process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test';

const ADMIN_USERNAME = 'admin';
const ADMIN_PASSWORD = 'e2e-init-pass-1234';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repoRoot, encoding: 'utf8', ...options });
  if (result.status !== 0) {
    throw new Error(
      `命令失败：${command} ${args.join(' ')}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    );
  }
  return result;
}

async function resetDatabase() {
  const requireFromApi = createRequire(path.join(apiDir, 'package.json'));
  const { PrismaClient } = requireFromApi('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    await prisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS public CASCADE');
    await prisma.$executeRawUnsafe('CREATE SCHEMA public');
  } finally {
    await prisma.$disconnect();
  }
  const prismaBin = path.join(apiDir, 'node_modules', '.bin', 'prisma');
  run(prismaBin, ['migrate', 'deploy'], { cwd: apiDir, env: { ...process.env, DATABASE_URL: dbUrl } });
}

async function waitFor(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status < 500) return;
      lastError = new Error(`status ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`等待 ${label} 就绪超时：${url}（${String(lastError)}）`);
}

function setCookies(res) {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const raw = res.headers.get('set-cookie');
  return raw ? [raw] : [];
}

const children = [];
function spawnService(name, command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.on('exit', (code, signal) => {
    if (code !== 0 && signal !== 'SIGTERM' && signal !== 'SIGKILL') {
      console.error(`[e2e] ${name} 提前退出 code=${code} signal=${signal}\n${output}`);
    }
  });
  children.push(child);
  return child;
}

function killChildren() {
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
}

async function main() {
  const apiPort = await getFreePort();
  const webPort = await getFreePort();
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const webOrigin = `http://127.0.0.1:${webPort}`;

  await resetDatabase();

  // 构建 API 与 Web（Web 的 rewrite 目标在构建时读取 API_INTERNAL_URL）
  run('pnpm', ['--filter', '@omnilife/api', 'build']);
  run('pnpm', ['--filter', '@omnilife/web', 'build'], {
    env: { ...process.env, API_INTERNAL_URL: apiOrigin, APP_ORIGIN: webOrigin },
  });

  spawnService('api', process.execPath, [path.join(apiDir, 'dist', 'main.js')], {
    cwd: apiDir,
    env: {
      ...process.env,
      API_PORT: String(apiPort),
      DATABASE_URL: dbUrl,
      ADMIN_USERNAME,
      ADMIN_PASSWORD,
      APP_ORIGIN: webOrigin,
      COOKIE_SECURE: 'false',
      TRUST_PROXY: 'false',
      LOGIN_RATE_LIMIT_MAX: '10',
      LOGIN_RATE_LIMIT_WINDOW_SEC: '900',
    },
  });
  await waitFor(`${apiOrigin}/api/health`, 20_000, 'API');

  const nextBin = path.join(webDir, 'node_modules', '.bin', 'next');
  spawnService('web', nextBin, ['start', '-p', String(webPort)], {
    cwd: webDir,
    env: { ...process.env, API_INTERNAL_URL: apiOrigin, APP_ORIGIN: webOrigin, PORT: String(webPort) },
  });
  await waitFor(`${webOrigin}/login`, 30_000, 'Web');

  // 1. 未登录访问 / → 重定向 /login?redirect=%2F
  let res = await fetch(`${webOrigin}/`, { redirect: 'manual' });
  assert.ok([302, 303, 307, 308].includes(res.status), `未登录 / 应重定向，实际 ${res.status}`);
  const location = res.headers.get('location') ?? '';
  assert.ok(location.startsWith('/login?redirect='), `跳转地址异常：${location}`);
  assert.equal(decodeURIComponent(location.split('redirect=')[1]), '/');

  // 2. 登录页面可访问且包含表单
  res = await fetch(`${webOrigin}/login?redirect=%2F`, { redirect: 'manual' });
  assert.equal(res.status, 200);
  const loginHtml = await res.text();
  assert.ok(loginHtml.includes('用户名') && loginHtml.includes('密码'));
  assert.ok(loginHtml.includes('type="password"'));
  assert.equal(loginHtml.includes(ADMIN_PASSWORD), false);

  // 3. 经同源 rewrite 登录（Origin 为站点源、代理后 Host 与站点源不同）通过 Origin 校验
  res = await fetch(`${webOrigin}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webOrigin },
    body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD }),
    redirect: 'manual',
  });
  assert.equal(res.status, 200, `登录应成功，实际 ${res.status}`);
  const loginBody = await res.json();
  assert.equal(loginBody.user.username, ADMIN_USERNAME);
  assert.equal(loginBody.workspace.name, '个人空间');
  const sessionSetCookie = setCookies(res).find((value) => value.startsWith('omnilife_session='));
  assert.ok(sessionSetCookie, '应设置会话 Cookie');
  assert.match(sessionSetCookie, /HttpOnly/);
  assert.match(sessionSetCookie, /SameSite=Lax/);
  assert.match(sessionSetCookie, /Path=\//);
  assert.match(sessionSetCookie, /Max-Age=604800/);
  const cookie = sessionSetCookie.split(';')[0];
  const token = cookie.slice('omnilife_session='.length);

  // 4. 已登录访问首页：展示用户名与个人空间，可退出；HTML 不含密码与令牌
  res = await fetch(`${webOrigin}/`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(res.status, 200);
  const homeHtml = await res.text();
  assert.ok(homeHtml.includes(ADMIN_USERNAME));
  assert.ok(homeHtml.includes('个人空间'));
  assert.ok(homeHtml.includes('退出登录'));
  assert.equal(homeHtml.includes(ADMIN_PASSWORD), false);
  assert.equal(homeHtml.includes(token), false);

  // 5. 经 rewrite 的 /api/auth/me 与 /api/health
  res = await fetch(`${webOrigin}/api/auth/me`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).user.username, ADMIN_USERNAME);
  res = await fetch(`${webOrigin}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });

  // 6. 跨站 Origin 被拒（403）
  res = await fetch(`${webOrigin}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
    body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD }),
    redirect: 'manual',
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'FORBIDDEN_ORIGIN');

  // 7. 登出：204 + 清 Cookie，旧 Cookie 失效
  res = await fetch(`${webOrigin}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie, origin: webOrigin },
    redirect: 'manual',
  });
  assert.equal(res.status, 204);
  const clearCookie = setCookies(res).find((value) => value.startsWith('omnilife_session='));
  assert.ok(clearCookie, '登出应清除 Cookie');
  assert.match(clearCookie, /Max-Age=0/);
  res = await fetch(`${webOrigin}/api/auth/me`, { headers: { cookie } });
  assert.equal(res.status, 401);
  res = await fetch(`${webOrigin}/`, { headers: { cookie }, redirect: 'manual' });
  assert.ok([302, 303, 307, 308].includes(res.status), '旧 Cookie 访问首页应重定向到登录页');

  // 8. 登出仅接受 POST
  res = await fetch(`${webOrigin}/api/auth/logout`, { method: 'GET', redirect: 'manual' });
  assert.ok(res.status === 404 || res.status === 405, `GET 登出应 404/405，实际 ${res.status}`);

  console.log('E2E 通过：J-001 登录旅程（未登录跳转 → 登录 → 首页 → 登出）与代理下 Origin 校验均符合预期');
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  killChildren();
}
