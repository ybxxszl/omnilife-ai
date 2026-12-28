// 端到端 / 浏览器旅程用例（J-001）：启动真实 API 与 Web（Next.js），经同源 rewrite 验证未登录跳转、登录、首页、登出与 Origin 校验。
// 需要可用的 PostgreSQL：通过 TEST_DATABASE_URL 指定（默认 postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test）。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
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
const MODEL_KEY_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
const MODEL_API_KEY = 'sk-e2e-model-secret-5566';
const STREAM_DELTAS = ['流式', '回复'];

/** 本地 OpenAI 兼容替身上游：流式请求返回固定 delta，非流式（测试连接）返回最小 JSON。 */
async function startFakeUpstream() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      requests.push({ url: req.url, method: req.method, headers: req.headers, body });
      if (body && body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        for (const text of STREAM_DELTAS) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'e2e-fake', choices: [{ message: { role: 'assistant', content: 'p' } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

let fakeUpstream = null;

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
  child.getOutput = () => output;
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

  const apiService = spawnService('api', process.execPath, [path.join(apiDir, 'dist', 'main.js')], {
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
      MODEL_KEY_ENCRYPTION_KEY,
    },
  });
  await waitFor(`${apiOrigin}/api/health`, 20_000, 'API');

  const nextBin = path.join(webDir, 'node_modules', '.bin', 'next');
  const webService = spawnService('web', nextBin, ['start', '-p', String(webPort)], {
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

  // 2.1 登录页回跳参数：合法站内路径保留传入表单；跨站/协议相对地址被过滤为 /
  // 说明：Next 的路由状态载荷会原样记录当前 URL，故只断言传给登录表单的 target 属性值
  const targetOf = (html) => {
    // 同时兼容 RSC 载荷中的转义（\"target\":\"/x\"）与未转义（"target":"/x"）两种写法
    const match = html.match(/\\?"target\\?":\\?"(.*?)\\?"/);
    return match ? match[1] : null;
  };

  res = await fetch(`${webOrigin}/login?redirect=%2Fworkspace`, { redirect: 'manual' });
  assert.equal(res.status, 200);
  assert.equal(targetOf(await res.text()), '/workspace', '合法站内回跳目标应传入登录表单');

  res = await fetch(`${webOrigin}/login?redirect=%2F%2Fevil.example%2Fsteal`, { redirect: 'manual' });
  assert.equal(res.status, 200);
  assert.equal(targetOf(await res.text()), '/', '跨站回跳目标应回退为 /');

  // 2.2 错误密码：401 统一错误体，不设置 Cookie
  const wrongPassword = 'wrong-e2e-xk2p-7719';
  res = await fetch(`${webOrigin}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: webOrigin },
    body: JSON.stringify({ username: ADMIN_USERNAME, password: wrongPassword }),
    redirect: 'manual',
  });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, 'INVALID_CREDENTIALS');
  assert.equal(
    setCookies(res).some((value) => value.startsWith('omnilife_session=')),
    false,
    '登录失败不应设置会话 Cookie',
  );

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
  // 首页提供域二入口（对话中心 / 模型配置）
  assert.ok(homeHtml.includes('href="/chat"') && homeHtml.includes('对话中心'));
  assert.ok(homeHtml.includes('href="/model"') && homeHtml.includes('模型配置'));

  // 4.1 已登录访问 /login → 重定向回首页
  res = await fetch(`${webOrigin}/login`, { headers: { cookie }, redirect: 'manual' });
  assert.ok([302, 303, 307, 308].includes(res.status), `已登录访问 /login 应重定向，实际 ${res.status}`);
  const loginLocation = res.headers.get('location') ?? '';
  assert.equal(new URL(loginLocation, webOrigin).pathname, '/', `已登录访问 /login 应跳转 /，实际 ${loginLocation}`);

  // 5. 经 rewrite 的 /api/auth/me 与 /api/health
  res = await fetch(`${webOrigin}/api/auth/me`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).user.username, ADMIN_USERNAME);
  res = await fetch(`${webOrigin}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });

  // 5.1 域二（J-002 / J-003）：模型配置 → 测试连接 → 创建会话 → 经 rewrite 流式回复 → 页面可见
  fakeUpstream = await startFakeUpstream();
  res = await fetch(`${webOrigin}/model`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(res.status, 200);
  const modelHtml = await res.text();
  assert.ok(modelHtml.includes('模型配置') && modelHtml.includes('name="baseUrl"') && modelHtml.includes('name="apiKey"'));
  assert.equal(modelHtml.includes(MODEL_API_KEY), false);

  res = await fetch(`${webOrigin}/chat`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(res.status, 200);
  const chatHtml = await res.text();
  assert.ok(chatHtml.includes('新建会话') && chatHtml.includes('对话中心'));

  res = await fetch(`${webOrigin}/api/model-config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie, origin: webOrigin },
    body: JSON.stringify({ baseUrl: `${fakeUpstream.baseUrl}/`, apiKey: MODEL_API_KEY, model: 'e2e-model' }),
  });
  assert.equal(res.status, 200);
  const modelConfigText = await res.text();
  assert.equal(modelConfigText.includes(MODEL_API_KEY), false, '保存响应不得回显 API Key');
  const modelConfig = JSON.parse(modelConfigText).config;
  assert.equal(modelConfig.baseUrl, fakeUpstream.baseUrl);
  assert.equal(modelConfig.apiKeyMasked, '••••5566');

  res = await fetch(`${webOrigin}/api/model-config/test`, {
    method: 'POST',
    headers: { cookie, origin: webOrigin },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  const testRequest = fakeUpstream.requests.at(-1);
  assert.equal(testRequest.headers.authorization, `Bearer ${MODEL_API_KEY}`);
  assert.equal(testRequest.body.stream, false);
  assert.equal(testRequest.body.max_tokens, 1);

  res = await fetch(`${webOrigin}/api/conversations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: webOrigin },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 201);
  const conversation = (await res.json()).conversation;
  assert.equal(conversation.title, '新会话');

  // 经同源 rewrite 的流式消息：SSE 事件透传
  res = await fetch(`${webOrigin}/api/conversations/${conversation.id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: webOrigin },
    body: JSON.stringify({ content: '你好，E2E 对话' }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
  const sseText = await res.text();
  assert.ok(sseText.includes('event: delta'), '应经 rewrite 收到 delta 事件');
  assert.ok(sseText.includes('event: done'), '应经 rewrite 收到 done 事件');
  assert.ok(sseText.includes('流式') && sseText.includes('回复'));
  assert.equal(sseText.includes(MODEL_API_KEY), false);
  const streamRequest = fakeUpstream.requests.at(-1);
  assert.equal(streamRequest.body.model, 'e2e-model');
  assert.equal(streamRequest.body.stream, true);
  assert.deepEqual(streamRequest.body.messages, [{ role: 'user', content: '你好，E2E 对话' }]);

  // 会话详情页 SSR：标题自动生成 + 消息可见 + 页面不含模型 Key
  res = await fetch(`${webOrigin}/chat?c=${encodeURIComponent(conversation.id)}`, {
    headers: { cookie },
    redirect: 'manual',
  });
  assert.equal(res.status, 200);
  const detailHtml = await res.text();
  assert.ok(detailHtml.includes('你好，E2E 对话'));
  assert.ok(detailHtml.includes('流式回复'));
  assert.equal(detailHtml.includes(MODEL_API_KEY), false);

  // /chat?c=<不存在的 id>：不崩溃且不打开任何会话
  res = await fetch(`${webOrigin}/chat?c=00000000-0000-0000-0000-000000000000`, {
    headers: { cookie },
    redirect: 'manual',
  });
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes('还没有打开的会话'));

  // 模型配置页 SSR：显示掩码，不回显明文 Key
  res = await fetch(`${webOrigin}/model`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(res.status, 200);
  const modelHtmlAfter = await res.text();
  assert.ok(modelHtmlAfter.includes('••••5566'));
  assert.ok(modelHtmlAfter.includes('e2e-model'));
  assert.equal(modelHtmlAfter.includes(MODEL_API_KEY), false);

  // 未登录访问 /chat、/model 重定向到登录页
  for (const target of ['/chat', '/model']) {
    res = await fetch(`${webOrigin}${target}`, { redirect: 'manual' });
    assert.ok([302, 303, 307, 308].includes(res.status), `未登录 ${target} 应重定向，实际 ${res.status}`);
    const loc = res.headers.get('location') ?? '';
    assert.ok(loc.startsWith('/login?redirect='), `${target} 跳转地址异常：${loc}`);
    assert.equal(decodeURIComponent(loc.split('redirect=')[1]), target);
  }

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

  // 9. 运行日志不包含管理员密码、错误登录密码与会话令牌
  // 先确认确实采集到了服务输出（否则「日志不含敏感值」的断言没有意义）
  const apiOutput = apiService.getOutput();
  const webOutput = webService.getOutput();
  assert.ok(apiOutput.includes('OmniLife API 已启动'), '应采集到 API 启动日志');
  assert.ok(webOutput.length > 0, '应采集到 Web 服务输出');
  assert.equal(apiOutput.includes(ADMIN_PASSWORD), false, 'API 日志不得包含管理员密码');
  assert.equal(apiOutput.includes(wrongPassword), false, 'API 日志不得包含登录请求密码');
  assert.equal(apiOutput.includes(token), false, 'API 日志不得包含会话令牌');
  assert.equal(apiOutput.includes(MODEL_API_KEY), false, 'API 日志不得包含模型 API Key');
  assert.equal(webOutput.includes(ADMIN_PASSWORD), false, 'Web 日志不得包含管理员密码');
  assert.equal(webOutput.includes(wrongPassword), false, 'Web 日志不得包含登录请求密码');
  assert.equal(webOutput.includes(token), false, 'Web 日志不得包含会话令牌');
  assert.equal(webOutput.includes(MODEL_API_KEY), false, 'Web 日志不得包含模型 API Key');

  console.log('E2E 通过：J-001 登录旅程与代理下 Origin 校验、J-002 模型配置、J-003 流式对话与页面渲染均符合预期');
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  killChildren();
  fakeUpstream?.close();
}
