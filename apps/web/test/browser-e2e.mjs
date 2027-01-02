// 真实浏览器端到端用例（J-003 / J-004）：用本机 Chrome 经 CDP 驱动前端交互。
// 覆盖抽屉开关与焦点圈闭、发送与流式渲染、停止生成、重命名、删除，以及后端故障时的服务不可用提示。
// 前置：可用的 PostgreSQL 测试库（TEST_DATABASE_URL）与本机 Chrome；缺失时明确报错并非零退出，不允许门禁把 SKIP 记成 PASS。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webDir, '../..');
const apiDir = path.join(repoRoot, 'apps', 'api');
const dbUrl = process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test';

const ADMIN_USERNAME = 'admin';
const ADMIN_PASSWORD = 'browser-e2e-5r7k-2931';
const MODEL_API_KEY = 'sk-browser-e2e-secret';
const MODEL_NAME = 'browser-e2e-model';
const STOP_MARKER = '停止生成测试';
const TOOL_MARKER = '工具状态测试';
const WRITE_MARKER = '写入确认测试';
const DENY_MARKER = '写入拒绝测试';
const MCP_MARKER = '外部工具测试';
const MCP_DENY_MARKER = '外部工具拒绝测试';
const NORMAL_DELTAS = ['浏览器', '流式', '渲染完成'];

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate));
}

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
    throw new Error(`命令失败：${command} ${args.join(' ')}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  }
  return result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(url, timeoutMs, label, expectedStatus = 200) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status === expectedStatus) {
        await res.arrayBuffer();
        return;
      }
      lastError = new Error(`status ${res.status}（期望 ${expectedStatus}）`);
    } catch (error) {
      lastError = error;
    }
    await sleep(300);
  }
  throw new Error(`等待 ${label} 就绪超时：${url}（${String(lastError)}）`);
}

async function databaseAvailable() {
  const requireFromApi = createRequire(path.join(apiDir, 'package.json'));
  const { PrismaClient } = requireFromApi('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    await prisma.$connect();
    return true;
  } catch {
    return false;
  } finally {
    await prisma.$disconnect();
  }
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

/** 可控的 OpenAI 兼容替身上游：普通消息分段吐字；含 STOP_MARKER 的消息慢速长流，便于验证中止与部分保留。 */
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
      requests.push({ url: req.url, body });
      if (body?.stream !== true) {
        // 非流式补全（D-063）：定时任务执行走非流式 /chat/completions
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: '浏览器定时任务回复：今天的简报。' } }],
          }),
        );
        return;
      }
      const lastMessage = (body?.messages ?? []).at(-1);
      const mcpToolName = Array.isArray(body?.tools)
        ? body.tools
            .map((tool) => tool.function?.name)
            .find((name) => typeof name === 'string' && name.startsWith('mcp__'))
        : null;
      const wantsMcpTool =
        typeof mcpToolName === 'string' &&
        lastMessage?.role === 'user' &&
        typeof lastMessage.content === 'string' &&
        (lastMessage.content.includes(MCP_MARKER) || lastMessage.content.includes(MCP_DENY_MARKER));
      if (wantsMcpTool) {
        const args = JSON.stringify({ q: '浏览器外部检索' });
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_browser_mcp',
                      type: 'function',
                      function: { name: mcpToolName, arguments: args },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }
      const wantsWriteTool =
        Array.isArray(body?.tools) &&
        body.tools.some((tool) => tool.function?.name === 'save_memory') &&
        lastMessage?.role === 'user' &&
        typeof lastMessage.content === 'string' &&
        (lastMessage.content.includes(WRITE_MARKER) || lastMessage.content.includes(DENY_MARKER));
      if (wantsWriteTool) {
        const args = JSON.stringify({ content: '浏览器保存的偏好：喝乌龙茶', kind: 'preference' });
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_browser_write',
                      type: 'function',
                      function: { name: 'save_memory', arguments: args },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }
      const wantsTool =
        Array.isArray(body?.tools) &&
        body.tools.length > 0 &&
        lastMessage?.role === 'user' &&
        typeof lastMessage.content === 'string' &&
        lastMessage.content.includes(TOOL_MARKER);
      const toolFollowup = lastMessage?.role === 'tool';
      if (wantsTool) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_browser_1',
                      type: 'function',
                      function: { name: 'get_current_time', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }
      // 定时任务执行增强（D-067）：TOOLS_ENABLED=true 时定时任务走流式工具循环，按任务指令返回固定回复
      const scheduledPrompt =
        Array.isArray(body?.tools) &&
        body.tools.length > 0 &&
        lastMessage?.role === 'user' &&
        typeof lastMessage.content === 'string' &&
        (lastMessage.content.includes('总结昨天的工作，列出今天的三个重点。') || lastMessage.content.includes('整理今天的待办'));
      if (scheduledPrompt) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: '浏览器定时任务回复：今天的简报。' } }] })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }
      const lastUser = [...(body?.messages ?? [])].reverse().find((item) => item.role === 'user');
      const slow = typeof lastUser?.content === 'string' && lastUser.content.includes(STOP_MARKER);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      const deltas = slow ? Array.from({ length: 20 }, (_, index) => `第${index + 1}段`) : NORMAL_DELTAS;
      const interval = slow ? 300 : 400;
      // 工具轮次后的第二轮延迟首段文本，给浏览器留出渲染「已完成」工具状态的观察窗口
      const initialDelay = toolFollowup ? 1200 : slow ? 120 : 200;
      let index = 0;
      let closed = false;
      // 连接关闭以响应对象为准；请求体的 close 在读完 body 时就会触发，不能用作断连信号
      res.on('close', () => {
        closed = true;
      });
      const tick = () => {
        if (closed || res.destroyed) return;
        if (index >= deltas.length) {
          res.end('data: [DONE]\n\n');
          return;
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: deltas[index] } }] })}\n\n`);
        index += 1;
        setTimeout(tick, interval);
      };
      setTimeout(tick, initialDelay);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** 可控的假 MCP 服务：initialize / tools/list / tools/call，记录每次调用的请求头与参数。 */
async function startFakeMcpServer() {
  const requests = [];
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const method = typeof body.method === 'string' ? body.method : '';
      const params = body.params ?? {};
      requests.push({ method, headers: req.headers, params });
      if (method === 'tools/call') calls.push({ headers: req.headers, params });
      const json = (payload, headers = {}) => {
        res.writeHead(200, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(payload));
      };
      if (method === 'initialize') {
        json(
          { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } },
          { 'mcp-session-id': 'browser-mcp-session' },
        );
        return;
      }
      if (method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (method === 'tools/list') {
        json({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            tools: [
              {
                name: 'search',
                description: '搜索外部文档',
                inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
              },
            ],
          },
        });
        return;
      }
      if (method === 'tools/call') {
        json({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [
              { type: 'text', text: `外部工具结果：${String(params.name)} ${JSON.stringify(params.arguments)}` },
            ],
          },
        });
        return;
      }
      json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'method not found' } });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    requests,
    calls,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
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
      console.error(`[browser-e2e] ${name} 提前退出 code=${code} signal=${signal}\n${output}`);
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

/** 极简 CDP 客户端：命令/事件复用一条 WebSocket，命令按 id 匹配响应。 */
class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.dialogAccept = false;
    this.nativeDialogs = [];
    this.pageErrors = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(new Error(`${message.error.message} (${message.error.code})`));
        else entry.resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.pageErrors.push(message.params?.exceptionDetails?.exception?.description ?? message.params?.exceptionDetails?.text ?? 'unknown');
      }
      if (message.method === 'Page.javascriptDialogOpening') {
        // 界面已统一走自定义确认对话框（D-075）；原生对话框出现即记录并在用例末尾断言为 0
        this.nativeDialogs.push(message.params?.message ?? '');
        void this.send('Page.handleJavaScriptDialog', { accept: this.dialogAccept });
      }
    });
  }

  static async connect(wsUrl) {
    const socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    return new Cdp(socket);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时：${method}`));
      }, 15_000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`页面脚本异常：${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description ?? ''}`);
    }
    return result.result.value;
  }

  async waitFor(expression, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    let value;
    while (Date.now() < deadline) {
      // 导航/水合期间执行上下文可能被销毁，重试而不是把瞬时异常当作用例失败
      try {
        value = await this.evaluate(expression);
      } catch {
        value = undefined;
      }
      if (value) return value;
      await sleep(80);
    }
    let snapshot = '';
    try {
      snapshot = await this.evaluate('`${location.href} | nav=${!!document.querySelector(".nav-trigger")} | drawer=${!!document.querySelector("#chat-drawer")} | ready=${document.readyState} | ${document.body.innerText.slice(0, 400)}`');
    } catch {
      snapshot = '页面上下文不可用';
    }
    throw new Error(`等待页面条件超时：${label}（最后取值 ${JSON.stringify(value)}；页面 ${snapshot}；页面异常 ${JSON.stringify(this.pageErrors.slice(0, 3))}）`);
  }

  async click(selector) {
    const point = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    assert.ok(point, `未找到可点击元素：${selector}`);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1,
    });
  }

  async typeText(text) {
    await this.send('Input.insertText', { text });
    await this.settle();
  }

  /** 聚焦后用浏览器输入管道插入文本（触发 React 受控组件的原生 input 事件）；replace 为 true 时先全选替换已有内容。 */
  async fill(selector, text, replace = false) {
    await this.evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); ${replace ? 'el.select();' : ''} })()`,
    );
    await this.send('Input.insertText', { text });
    await this.settle();
  }

  /** 等刚触发的输入/状态提交进 DOM：让出两帧，最多等 100ms 兜底（踩坑 #24）。 */
  async settle() {
    await this.evaluate(`new Promise((resolve) => {
      const timer = setTimeout(() => resolve(true), 100);
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(true); }));
    })`);
  }

  async pressKey(key, modifiers = 0) {
    const params = { key, code: key, windowsVirtualKeyCode: key === 'Tab' ? 9 : key === 'Enter' ? 13 : 27, modifiers };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
  }

  close() {
    this.socket.close();
  }
}

/** 等待自定义确认对话框出现并点击主按钮；可断言标题/正文/按钮文案与危险主按钮配色。 */
async function acceptConfirm(cdp, expected = {}) {
  await cdp.waitFor('!!document.querySelector(".confirm-dialog")', 10_000, '确认对话框出现');
  const info = await cdp.evaluate(`(() => {
    const dialog = document.querySelector('.confirm-dialog');
    const accept = dialog.querySelector('.confirm-accept');
    const cancel = dialog.querySelector('.confirm-cancel');
    const style = getComputedStyle(accept);
    return {
      role: dialog.getAttribute('role'),
      modal: dialog.getAttribute('aria-modal'),
      title: dialog.querySelector('.confirm-title')?.textContent ?? '',
      body: dialog.querySelector('.confirm-body')?.textContent ?? '',
      accept: accept?.textContent ?? '',
      cancel: cancel?.textContent ?? '',
      acceptBg: style.backgroundColor,
      acceptColor: style.color,
      focusedCancel: document.activeElement === cancel,
    };
  })()`);
  assert.equal(info.role, 'alertdialog', '确认框应为 alertdialog');
  assert.equal(info.modal, 'true', '确认框应 aria-modal');
  assert.equal(info.cancel, '取消', '确认框取消按钮文案');
  if (expected.title !== undefined) assert.equal(info.title, expected.title, '确认框标题');
  if (expected.titleIncludes !== undefined) {
    assert.ok(info.title.includes(expected.titleIncludes), `确认框标题应包含「${expected.titleIncludes}」，实际「${info.title}」`);
  }
  if (expected.body !== undefined) assert.equal(info.body, expected.body, '确认框正文');
  if (expected.bodyIncludes !== undefined) {
    assert.ok(info.body.includes(expected.bodyIncludes), `确认框正文应包含「${expected.bodyIncludes}」，实际「${info.body}」`);
  }
  if (expected.accept !== undefined) assert.equal(info.accept, expected.accept, '确认框主按钮文案');
  if (expected.danger === true) {
    assert.equal(info.acceptBg, 'rgb(255, 155, 164)', '危险主按钮应为实底 --danger');
    assert.equal(info.acceptColor, 'rgb(24, 10, 13)', '危险主按钮文字应为 --on-danger');
  }
  if (expected.danger === false) {
    assert.notEqual(info.acceptBg, 'rgb(255, 155, 164)', '非危险确认主按钮不用实底危险色');
  }
  assert.equal(info.focusedCancel, true, '确认框初始焦点应在「取消」');
  await cdp.click('.confirm-dialog .confirm-accept');
  await cdp.waitFor('!document.querySelector(".confirm-dialog")', 10_000, '确认对话框关闭');
  return info;
}

async function startChrome(chromePath) {
  const debugPort = await getFreePort();
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'omnilife-chrome-'));
  spawnService('chrome', chromePath, [
    '--headless=new',
    '--window-size=1280,900',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ]);
  await waitFor(`http://127.0.0.1:${debugPort}/json/version`, 20_000, 'Chrome DevTools');
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' });
  const page = await target.json();
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return { cdp, userDataDir };
}

let fakeUpstream = null;
let fakeMcp = null;
let chromeDir = null;
let cdp = null;
let importFixtureDir = null;

async function main() {
  // 前置缺失必须让门禁记为 fail：gate.mjs 按退出码判定，返回 0 的 SKIP 会被误记成 pass。
  // 需要临时跳过浏览器 E2E 时，应显式不使用含 browser-e2e 阶段的全量门禁，而不是在这里静默放行。
  const chromePath = findChrome();
  assert.ok(chromePath, '未检测到 Chrome：浏览器端到端用例未运行，请安装 Chrome 或设置 CHROME_PATH 指向可执行文件');
  assert.ok(
    await databaseAvailable(),
    '测试库不可达：浏览器端到端用例未运行，需 TEST_DATABASE_URL 指向可清空的 PostgreSQL 测试库',
  );

  const apiPort = await getFreePort();
  const webPort = await getFreePort();
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const webOrigin = `http://127.0.0.1:${webPort}`;

  await resetDatabase();
  run('pnpm', ['--filter', '@omnilife/api', 'build']);
  run('pnpm', ['--filter', '@omnilife/web', 'build'], {
    env: { ...process.env, API_INTERNAL_URL: apiOrigin, APP_ORIGIN: webOrigin },
  });
  fakeUpstream = await startFakeUpstream();
  fakeMcp = await startFakeMcpServer();

  const apiBaseEnv = {
    ...process.env,
    API_PORT: String(apiPort),
    DATABASE_URL: dbUrl,
    ADMIN_USERNAME,
    ADMIN_PASSWORD,
    APP_ORIGIN: webOrigin,
    COOKIE_SECURE: 'false',
    TRUST_PROXY: 'false',
    MODEL_BASE_URL: fakeUpstream.baseUrl,
    MODEL_API_KEY,
    MODEL_NAME,
    TOOLS_ENABLED: 'true',
    MCP_ENABLED: 'true',
  };
  let apiService = spawnService('api', process.execPath, [path.join(apiDir, 'dist', 'main.js')], {
    cwd: apiDir,
    env: apiBaseEnv,
  });
  await waitFor(`${apiOrigin}/api/health`, 20_000, 'API');
  const nextBin = path.join(webDir, 'node_modules', '.bin', 'next');
  const webService = spawnService('web', nextBin, ['start', '-p', String(webPort)], {
    cwd: webDir,
    env: { ...process.env, API_INTERNAL_URL: apiOrigin, APP_ORIGIN: webOrigin, PORT: String(webPort) },
  });
  await waitFor(`${webOrigin}/login`, 30_000, 'Web');

  const chrome = await startChrome(chromePath);
  cdp = chrome.cdp;
  chromeDir = chrome.userDataDir;

  // 1. 真实浏览器登录（点击输入框、原生输入、点击提交）
  await cdp.navigate(`${webOrigin}/login?redirect=%2F`);
  await cdp.waitFor('!!document.querySelector("#username") && !!document.querySelector(".submit")', 15_000, '登录表单');
  await sleep(1000);
  await cdp.fill('#username', ADMIN_USERNAME);
  await cdp.fill('#password', ADMIN_PASSWORD);
  assert.deepEqual(
    await cdp.evaluate('[document.querySelector("#username").value, document.querySelector("#password").value]'),
    [ADMIN_USERNAME, ADMIN_PASSWORD],
    '浏览器输入应进入登录表单',
  );
  await cdp.click('.submit');
  await cdp.waitFor('location.pathname === "/" && document.body.innerText.includes("欢迎回来")', 15_000, '登录跳转首页');
  assert.equal(await cdp.evaluate('document.body.innerText.includes("退出登录")'), true, '已登录首页应显示退出按钮');

  // 2. 顶栏「对话中心」打开抽屉，初始焦点落在关闭按钮，ARIA 语义完整
  await cdp.waitFor('!!document.querySelector(".nav-trigger")', 10_000, '顶栏对话中心入口');
  await sleep(1000);
  await cdp.click('.nav-trigger');
  await cdp.waitFor('!!document.querySelector("#chat-drawer")', 10_000, '对话抽屉');
  assert.equal(await cdp.evaluate('document.querySelector("#chat-drawer").getAttribute("role")'), 'dialog');
  assert.equal(await cdp.evaluate('document.querySelector("#chat-drawer").getAttribute("aria-modal")'), 'true');
  assert.equal(await cdp.evaluate('document.querySelector(".nav-trigger").getAttribute("aria-expanded")'), 'true');
  assert.equal(await cdp.evaluate('document.activeElement?.getAttribute("aria-label")'), '关闭对话', '初始焦点应在关闭按钮');
  assert.equal(await cdp.evaluate('getComputedStyle(document.body).overflow'), 'hidden', '打开抽屉应锁背景滚动');
  // 等会话列表真正加载完（加载中与空列表都渲染 .chat-side-empty，需按文案区分），否则主区可能在
  // 加载态（无按钮）与空态（多一个「新建会话」.btn）之间切换，导致下面计算的最后可聚焦元素错位
  await cdp.waitFor(
    'document.querySelector(".chat-side-empty")?.textContent?.includes("还没有会话") || !!document.querySelector(".conv-list")',
    10_000,
    '会话列表加载',
  );

  // 3. 焦点圈闭：从第一个可聚焦元素 Shift+Tab 到最后一个，再 Tab 回到第一个（断言具体元素）
  const focusables = await cdp.evaluate(`(() => {
    const sel = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return [...document.querySelector('#chat-drawer').querySelectorAll(sel)]
      .filter((el) => el.offsetParent !== null)
      .map((el) => el.getAttribute('aria-label') || el.className || el.tagName);
  })()`);
  assert.ok(focusables.length >= 2, '抽屉内应有多个可聚焦元素');
  const activeLabel = 'document.activeElement?.getAttribute("aria-label") || document.activeElement?.className || document.activeElement?.tagName || ""';
  await cdp.evaluate('document.querySelector(".drawer-close").focus()');
  assert.equal(await cdp.evaluate(activeLabel), focusables[0], '关闭按钮应为抽屉内第一个可聚焦元素');
  await cdp.pressKey('Tab', 8);
  assert.equal(await cdp.evaluate(activeLabel), focusables.at(-1), 'Shift+Tab 应把焦点圈到最后一个可聚焦元素');
  await cdp.pressKey('Tab');
  assert.equal(await cdp.evaluate(activeLabel), focusables[0], 'Tab 应把焦点从最后一个圈回第一个');

  // 4. Esc 关闭抽屉，焦点归还触发按钮，背景滚动恢复
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#chat-drawer")', 10_000, '抽屉关闭');
  assert.equal(await cdp.evaluate('document.activeElement?.classList.contains("nav-trigger")'), true, '关闭后焦点应归还顶栏对话中心入口');
  assert.notEqual(await cdp.evaluate('getComputedStyle(document.body).overflow'), 'hidden', '关闭后应恢复背景滚动');

  // 5. 新建会话并发送：观察流式渲染的中间态与最终落库结果
  await cdp.click('.nav-trigger');
  await cdp.waitFor('!!document.querySelector("#chat-drawer")', 10_000, '再次打开抽屉');
  await cdp.click('.chat-side-head .btn--small');
  await cdp.waitFor('document.querySelector(".conv-select")?.textContent?.includes("新会话")', 10_000, '新建会话');
  // 页面内高频采样：CDP 往返延迟会错过中间态，这里在浏览器里记录每条 assistant 内容变化
  await cdp.evaluate(`(() => {
    window.__streamSamples = [];
    window.__recordStreamSample = () => {
      const tail = [...document.querySelectorAll(".msg--assistant .msg-body")].at(-1);
      window.__streamSamples.push({
        text: tail?.textContent ?? "",
        cursor: Boolean(document.querySelector(".msg-cursor")),
        done: Boolean([...document.querySelectorAll(".chat-composer-row .btn")].find((b) => b.textContent.includes("发送"))),
      });
    };
    window.__streamTimer = setInterval(window.__recordStreamSample, 30);
  })()`);
  await cdp.click('.chat-input');
  await cdp.typeText('浏览器端到端你好');
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  await cdp.waitFor('document.querySelectorAll(".msg--user").length === 1', 10_000, '用户消息渲染');
  await cdp.waitFor(
    'document.body.innerText.includes("浏览器流式渲染完成") && [...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送"))',
    20_000,
    '流式回复完成',
  );
  // waitFor 一看到完整文本就返回，若立刻 clearInterval，30ms 采样可能刚好错过最终态（踩坑 #18）。
  // 收尾前同步补采一次，保证样本里一定包含结束时的 DOM 状态，而不是把「没采到」误判成「没渲染」。
  const samples = await cdp.evaluate('(window.__recordStreamSample(), clearInterval(window.__streamTimer), window.__streamSamples)');
  const shapes = [...new Set(samples.map((item) => item.text))];
  // SSE 必须逐段增量渲染：API 的 no-cache, no-transform 使同源 rewrite 的压缩层跳过本响应（踩坑 #15）。
  // 断言完整的中间态序列，任何缓冲/合并导致的「一次性呈现」都会在这里失败。
  console.log('[browser-e2e] 流式采样形态', shapes);
  assert.ok(samples.some((item) => item.cursor), '流式生成期间应出现流式光标');
  assert.deepEqual(shapes, ['', '浏览器', '浏览器流式', '浏览器流式渲染完成'], 'SSE 应逐段增量渲染，不得一次性呈现');
  assert.equal(samples.at(-1).text.includes('浏览器流式渲染完成'), true, '流式回复应完整渲染');
  assert.equal(await cdp.evaluate('document.querySelector(".chat-input").value'), '', '发送后输入框应清空');
  // 播报语义（F-14）：消息区 role=log 只播报新增消息；角色列视觉 emoji 隐藏、读屏有「你 / 助手 · 名称」
  assert.equal(await cdp.evaluate('document.querySelector(".chat-messages").getAttribute("role")'), 'log', '消息区应为 role=log');
  assert.equal(await cdp.evaluate('document.querySelector(".chat-messages").getAttribute("aria-live")'), 'polite');
  assert.equal(
    await cdp.evaluate('document.querySelector(".chat-messages").getAttribute("aria-relevant")'),
    'additions',
    '消息区只播报新增消息',
  );
  assert.equal(
    await cdp.evaluate('document.querySelector(".msg--user .msg-role .sr-only")?.textContent'),
    '你',
    '用户消息应提供读屏角色文案',
  );
  const assistantSr = await cdp.evaluate('document.querySelector(".msg--assistant .msg-role .sr-only")?.textContent ?? ""');
  assert.ok(assistantSr.startsWith('助手'), `助手消息读屏角色应含「助手」，实际：${assistantSr}`);
  assert.equal(
    await cdp.evaluate('document.querySelector(".msg--assistant .msg-role [aria-hidden]")?.getAttribute("aria-hidden")'),
    'true',
    '角色列视觉 emoji 应 aria-hidden',
  );

  // 6. 停止生成：慢速长流中点击停止，服务端保留已生成部分
  await cdp.click('.chat-input');
  await cdp.typeText(STOP_MARKER);
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  await cdp.waitFor('[...document.querySelectorAll(".btn--ghost")].some((b) => b.textContent.includes("停止生成"))', 10_000, '停止生成按钮');
  // 长流上游持续吐 6 秒：先留出约 800ms 让服务端已生成非空部分并逐段渲染到页面，
  // 再中止，才能验证「保留已生成部分」；也不能等太久，否则按钮自动消失。
  await sleep(800);
  await cdp.click('.chat-composer-row .btn--ghost');
  await cdp.waitFor('[...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送"))', 12_000, '停止后恢复发送');
  const preserved = await cdp.waitFor(`(() => {
    const bodies = [...document.querySelectorAll(".msg--assistant .msg-body")].map((el) => el.textContent ?? "");
    const tail = bodies.at(-1) ?? "";
    return tail.includes("第") && tail.length < 60 && bodies.length >= 2 ? tail : null;
  })()`, 10_000, '中止后同步已生成部分');
  assert.ok(preserved.includes('第'), '停止生成后应保留已生成的非空部分');
  assert.equal(await cdp.evaluate('document.body.innerText.includes("第20段")'), false, '中止后不应出现完整长流内容');

  // 7. 重命名会话：前端表单、保存按钮与标题同步
  await cdp.click('.conv-item .icon-btn');
  await cdp.waitFor('!!document.querySelector(".conv-rename input")', 10_000, '重命名输入框');
  await cdp.evaluate(`(() => {
    const input = document.querySelector(".conv-rename input");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await cdp.click('.conv-rename input');
  await cdp.typeText('浏览器用例重命名');
  await cdp.click('.conv-rename button[type="submit"]');
  await cdp.waitFor('document.querySelector(".conv-select")?.textContent?.includes("浏览器用例重命名")', 10_000, '重命名结果');
  assert.equal(
    await cdp.evaluate('document.querySelector("#chat-drawer-conv-title")?.textContent'),
    '浏览器用例重命名',
    '抽屉标题应同步新名称',
  );

  // 8. 删除会话：自定义确认对话框（F-03），Esc 只关确认框不关抽屉，取消归还焦点；确认后列表为空
  await cdp.click('.conv-item .icon-btn--danger');
  await cdp.waitFor('!!document.querySelector(".confirm-dialog")', 10_000, '删除会话确认框');
  const confirmInfo = await cdp.evaluate(`(() => {
    const dialog = document.querySelector('.confirm-dialog');
    const accept = dialog.querySelector('.confirm-accept');
    const cancel = dialog.querySelector('.confirm-cancel');
    const style = getComputedStyle(accept);
    return {
      role: dialog.getAttribute('role'),
      modal: dialog.getAttribute('aria-modal'),
      labelledby: dialog.getAttribute('aria-labelledby'),
      title: dialog.querySelector('.confirm-title')?.textContent ?? '',
      body: dialog.querySelector('.confirm-body')?.textContent ?? '',
      cancel: cancel?.textContent ?? '',
      accept: accept?.textContent ?? '',
      acceptBg: style.backgroundColor,
      acceptColor: style.color,
      focusedCancel: document.activeElement === cancel,
    };
  })()`);
  assert.equal(confirmInfo.role, 'alertdialog', '确认框应为 alertdialog');
  assert.equal(confirmInfo.modal, 'true', '确认框应 aria-modal');
  assert.equal(confirmInfo.labelledby, 'confirm-dialog-title');
  assert.equal(confirmInfo.title, '删除这个会话？');
  assert.equal(confirmInfo.body, '聊天记录会一起删掉，删了就找不回来。');
  assert.equal(confirmInfo.cancel, '取消');
  assert.equal(confirmInfo.accept, '删除会话');
  assert.equal(confirmInfo.acceptBg, 'rgb(255, 155, 164)', '危险主按钮应为实底 --danger');
  assert.equal(confirmInfo.acceptColor, 'rgb(24, 10, 13)', '危险主按钮文字应为 --on-danger');
  assert.equal(confirmInfo.focusedCancel, true, '初始焦点应在「取消」');
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector(".confirm-dialog")', 10_000, 'Esc 关闭确认框');
  assert.equal(
    await cdp.evaluate('!!document.querySelector("#chat-drawer") && document.querySelectorAll(".conv-item").length === 1'),
    true,
    'Esc 取消后会话仍在且对话抽屉未关闭',
  );
  assert.equal(
    await cdp.evaluate('document.activeElement?.classList.contains("icon-btn--danger")'),
    true,
    '取消后焦点应归还删除按钮',
  );
  await cdp.click('.conv-item .icon-btn--danger');
  await acceptConfirm(cdp, { title: '删除这个会话？', accept: '删除会话', danger: true });
  await cdp.waitFor('!document.querySelector(".conv-item")', 10_000, '会话删除');
  assert.equal(await cdp.evaluate('document.body.innerText.includes("还没有会话")'), true, '空列表应给出提示');

  // 8.5 助手选择器：7 个助手、默认选中 main；点击其他助手新建会话并切换人格上下文
  await cdp.waitFor('document.querySelectorAll(".agent-chip").length === 7', 10_000, '助手选择器');
  const chips = await cdp.evaluate(
    `[...document.querySelectorAll('.agent-chip')].map((el) => ({ slug: el.dataset.agentSlug, name: el.textContent.trim(), pressed: el.getAttribute('aria-pressed') }))`,
  );
  assert.deepEqual(
    chips.map((item) => item.slug),
    ['main', 'coder', 'listener', 'lifer', 'worker', 'lover', 'seer'],
    '助手选择器应按固定顺序展示 7 个助手',
  );
  assert.equal(chips.find((item) => item.slug === 'main')?.pressed, 'true', '无会话时默认选中 main 助手');
  await cdp.click('.agent-chip[data-agent-slug="coder"]');
  await cdp.waitFor(
    'document.querySelector(".chat-agent-tag")?.textContent?.includes("代码助手") && document.querySelector(".conv-select")?.textContent?.includes("新会话")',
    10_000,
    '切换到代码助手并新建会话',
  );
  assert.equal(
    await cdp.evaluate(`document.querySelector('.agent-chip[data-agent-slug="coder"]')?.getAttribute('aria-pressed')`),
    'true',
    '切换后代码助手应为选中态',
  );
  await cdp.click('.chat-input');
  await cdp.typeText('助手切换测试');
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  await cdp.waitFor(
    '[...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送")) && document.querySelector(".msg--assistant .msg-body")?.textContent?.includes("浏览器流式渲染完成")',
    20_000,
    '代码助手回复完成',
  );
  const agentRequest = fakeUpstream.requests.at(-1);
  assert.equal(agentRequest.body.messages[0].role, 'system');
  assert.ok(agentRequest.body.messages[0].content.includes('# 当前助手：代码助手 💻'));
  assert.equal(agentRequest.body.messages[0].content.includes('豆沙包'), false);
  assert.deepEqual(agentRequest.body.messages.slice(1), [{ role: 'user', content: '助手切换测试' }]);
  assert.equal(await cdp.evaluate('document.querySelectorAll(".conv-item").length'), 1, '切换助手新建会话，旧会话不残留');

  // 8.55 工具状态展示：模型返回 tool_calls 时，流式尾消息显示工具状态，完成后消失并渲染最终回复
  await cdp.click('.chat-input');
  await cdp.typeText(TOOL_MARKER);
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  const toolStatus = await cdp.waitFor(`(() => {
    const list = document.querySelector('.tool-status[aria-label="工具调用"]');
    const item = list?.querySelector('.tool-status-item--done[data-tool-name="get_current_time"]');
    if (!item) return null;
    return { text: item.textContent ?? "", hasDot: !!item.querySelector('.tool-status-dot'), count: list.children.length };
  })()`, 15_000, '工具状态展示');
  assert.equal(toolStatus.count, 1, '应展示一条工具调用状态');
  assert.equal(toolStatus.hasDot, true, '工具状态项应带状态圆点');
  assert.equal(toolStatus.text, '已完成：获取当前时间', '工具状态文案应友好可读');
  const toolRequest = fakeUpstream.requests.at(-2);
  assert.equal(toolRequest.body.messages.at(-1).role, 'user');
  assert.deepEqual(
    toolRequest.body.tools.map((tool) => tool.function.name),
    ['read_skill', 'search_memory', 'get_current_time'],
  );
  assert.ok(toolRequest.body.messages[0].content.includes('# 工具'));
  await cdp.waitFor(
    '[...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送")) && [...document.querySelectorAll(".msg--assistant .msg-body")].at(-1)?.textContent?.includes("浏览器流式渲染完成")',
    20_000,
    '工具调用后最终回复完成',
  );
  assert.equal(await cdp.evaluate('!document.querySelector(\'.tool-status[aria-label="工具调用"]\')'), true, '流式结束后应清除工具状态');

  // 8.56 写入工具确认交互（D-059）：等待确认展示预览与允许/拒绝按钮；允许后写入记忆，拒绝不写入
  const policyResult = await cdp.evaluate(`(async () => {
    const convRes = await fetch('/api/conversations', { credentials: 'same-origin', cache: 'no-store' });
    const convData = await convRes.json();
    const active = convData.conversations[0];
    const res = await fetch('/api/agents/' + encodeURIComponent(active.agentId) + '/tool-policy', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ allow: ['get_current_time', 'save_memory'] }),
    });
    return { status: res.status, body: await res.json() };
  })()`);
  assert.equal(policyResult.status, 200);
  assert.deepEqual(policyResult.body.tools, ['get_current_time', 'save_memory']);

  // 允许：等待确认 → 点击允许 → 已完成 → 最终回复完成并清除工具状态
  await cdp.click('.chat-input');
  await cdp.typeText(`${WRITE_MARKER} 记住我的偏好`);
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  const confirming = await cdp.waitFor(`(() => {
    const item = document.querySelector('.tool-status-item--confirming[data-tool-name="save_memory"]');
    if (!item) return null;
    return {
      text: item.querySelector('.tool-status-text')?.textContent ?? '',
      preview: item.querySelector('.tool-confirm-preview')?.textContent ?? '',
      buttons: [...item.querySelectorAll('.tool-confirm-btn')].map((b) => b.textContent.trim()),
      disabled: [...item.querySelectorAll('.tool-confirm-btn')].some((b) => b.disabled),
    };
  })()`, 15_000, '写入工具等待确认');
  assert.equal(confirming.text, '等待确认：保存记忆');
  assert.equal(confirming.preview, '浏览器保存的偏好：喝乌龙茶');
  assert.deepEqual(confirming.buttons, ['允许', '拒绝']);
  assert.equal(confirming.disabled, false, '确认按钮初始应可点击');
  await cdp.click('.tool-status-item--confirming[data-tool-name="save_memory"] .tool-confirm-btn:not(.btn--ghost)');
  const allowedDone = await cdp.waitFor(`(() => {
    const item = document.querySelector('.tool-status-item--done[data-tool-name="save_memory"]');
    return item ? item.querySelector('.tool-status-text')?.textContent ?? '' : null;
  })()`, 15_000, '允许后工具完成状态');
  assert.equal(allowedDone, '已完成：保存记忆');
  await cdp.waitFor(
    '[...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送")) && [...document.querySelectorAll(".msg--assistant .msg-body")].at(-1)?.textContent?.includes("浏览器流式渲染完成")',
    20_000,
    '写入确认后最终回复完成',
  );
  assert.equal(await cdp.evaluate('!document.querySelector(\'.tool-status[aria-label="工具调用"]\')'), true, '写入对话结束后应清除工具状态');
  const savedEntry = await cdp.evaluate(`(async () => {
    const res = await fetch('/api/memory/entries', { credentials: 'same-origin', cache: 'no-store' });
    const data = await res.json();
    return data.entries.find((entry) => entry.content === '浏览器保存的偏好：喝乌龙茶') ?? null;
  })()`);
  assert.ok(savedEntry, '允许确认后应写入记忆条目');
  assert.equal(savedEntry.source, 'tool');
  assert.equal(savedEntry.privacyTier, 'private');
  assert.equal(savedEntry.kind, 'preference');
  assert.equal(savedEntry.status, 'active');

  // 拒绝：等待确认 → 点击拒绝 → 已拒绝 → 不写库、不新增记忆条目
  await cdp.click('.chat-input');
  await cdp.typeText(`${DENY_MARKER} 不要保存`);
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  await cdp.waitFor(
    '!!document.querySelector(\'.tool-status-item--confirming[data-tool-name="save_memory"]\')',
    15_000,
    '第二次写入等待确认',
  );
  await cdp.click('.tool-status-item--confirming[data-tool-name="save_memory"] .tool-confirm-btn.btn--ghost');
  const deniedStatus = await cdp.waitFor(`(() => {
    const item = document.querySelector('.tool-status-item--denied[data-tool-name="save_memory"]');
    return item ? item.querySelector('.tool-status-text')?.textContent ?? '' : null;
  })()`, 15_000, '拒绝后工具状态');
  assert.equal(deniedStatus, '已拒绝：保存记忆');
  await cdp.waitFor(
    '[...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送")) && [...document.querySelectorAll(".msg--assistant .msg-body")].at(-1)?.textContent?.includes("浏览器流式渲染完成")',
    20_000,
    '拒绝确认后最终回复完成',
  );
  assert.equal(await cdp.evaluate('!document.querySelector(\'.tool-status[aria-label="工具调用"]\')'), true, '拒绝对话结束后应清除工具状态');
  const entriesAfterDeny = await cdp.evaluate(`(async () => {
    const res = await fetch('/api/memory/entries', { credentials: 'same-origin', cache: 'no-store' });
    return (await res.json()).entries;
  })()`);
  assert.equal(
    entriesAfterDeny.filter((entry) => entry.content === '浏览器保存的偏好：喝乌龙茶').length,
    1,
    '拒绝确认不应新增记忆条目',
  );

  // 清理：删除测试记忆条目并恢复默认工具策略，避免影响后续记忆抽屉用例
  const cleanupStatus = await cdp.evaluate(`(async () => {
    const delRes = await fetch('/api/memory/entries/${savedEntry.id}', { method: 'DELETE', credentials: 'same-origin' });
    const convRes = await fetch('/api/conversations', { credentials: 'same-origin', cache: 'no-store' });
    const active = (await convRes.json()).conversations[0];
    const patchRes = await fetch('/api/agents/' + encodeURIComponent(active.agentId) + '/tool-policy', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ allow: null, deny: [] }),
    });
    return { del: delRes.status, patch: patchRes.status };
  })()`);
  assert.equal(cleanupStatus.del, 204);
  assert.equal(cleanupStatus.patch, 200);

  // 工具调用历史回放（D-062）：历史消息只读展示工具状态，不显示允许/拒绝按钮
  const historyTools = await cdp.waitFor(`(() => {
    const lists = [...document.querySelectorAll('.tool-status--history[aria-label="历史工具调用"]')];
    if (lists.length === 0) return null;
    const items = lists.flatMap((list) => [...list.querySelectorAll('.tool-status-item')].map((li) => ({
      name: li.getAttribute('data-tool-name'),
      status: li.getAttribute('data-tool-status'),
      className: li.className,
      text: li.querySelector('.tool-status-text')?.textContent ?? '',
      confirmButtons: li.querySelectorAll('.tool-confirm-btn').length,
    })));
    const doneWrite = items.find((item) => item.name === 'save_memory' && item.status === 'done');
    const deniedWrite = items.find((item) => item.name === 'save_memory' && item.status === 'denied');
    if (!doneWrite || !deniedWrite) return null;
    return items;
  })()`, 15_000, '历史工具调用回放');
  const historyRead = historyTools.find((item) => item.name === 'get_current_time' && item.status === 'done');
  assert.ok(historyRead, '历史应回放只读工具调用');
  assert.ok(historyRead.text.includes('已完成：获取当前时间'));
  assert.ok(historyRead.className.includes('tool-status-item--done'));
  const historyDoneWrite = historyTools.find((item) => item.name === 'save_memory' && item.status === 'done');
  assert.ok(historyDoneWrite.text.includes('已完成：保存记忆'));
  assert.ok(historyDoneWrite.className.includes('tool-status-item--done'));
  const historyDeniedWrite = historyTools.find((item) => item.name === 'save_memory' && item.status === 'denied');
  assert.ok(historyDeniedWrite.text.includes('已拒绝：保存记忆'));
  assert.ok(historyDeniedWrite.className.includes('tool-status-item--denied'));
  assert.equal(historyTools.every((item) => item.confirmButtons === 0), true, '历史工具调用不应显示允许/拒绝按钮');

  // 导出按钮（D-062）：导出当前会话 Markdown 与全部会话 JSON，展示状态提示并触发本地下载
  await cdp.evaluate(`(() => {
    window.__exportDownloads = [];
    const original = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) { window.__exportDownloads.push(this.download); return; }
      return original.call(this);
    };
  })()`);
  await cdp.click('.chat-head-actions .btn--ghost');
  await cdp.waitFor(
    'document.querySelector(".chat-notice")?.innerText.includes("已导出会话：")',
    10_000,
    '导出会话提示',
  );
  const singleExportNotice = await cdp.evaluate('document.querySelector(".chat-notice")?.innerText ?? ""');
  assert.ok(singleExportNotice.endsWith('.md'), `导出会话提示应包含 .md 文件名，实际：${singleExportNotice}`);
  await cdp.click('.chat-side-actions .btn--ghost');
  await cdp.waitFor(
    'document.querySelector(".chat-notice")?.innerText.includes("已导出全部会话")',
    10_000,
    '导出全部会话提示',
  );
  const exportDownloads = await cdp.evaluate('window.__exportDownloads');
  assert.equal(exportDownloads.length, 2, '应触发两次本地下载');
  assert.ok(exportDownloads[0].endsWith('.md'), '单会话导出文件名应为 .md');
  assert.ok(
    exportDownloads[1].startsWith('conversations-') && exportDownloads[1].endsWith('.json'),
    '全部会话导出文件名应为 conversations-*.json',
  );

  // 8.57 外部 MCP 工具确认交互（D-060）：探测工具、等待确认展示参数 JSON 摘要、允许后调用远程、拒绝不调用
  const mcpSetup = await cdp.evaluate(`(async () => {
    const createRes = await fetch('/api/mcp-servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ name: 'docs', url: ${JSON.stringify(fakeMcp.url)}, token: 'browser-mcp-token' }),
    });
    const createdText = await createRes.text();
    const created = JSON.parse(createdText);
    const probeRes = await fetch('/api/mcp-servers/' + created.id + '/tools', { credentials: 'same-origin', cache: 'no-store' });
    const probeText = await probeRes.text();
    const probe = JSON.parse(probeText);
    const convRes = await fetch('/api/conversations', { credentials: 'same-origin', cache: 'no-store' });
    const active = (await convRes.json()).conversations[0];
    const patchRes = await fetch('/api/agents/' + encodeURIComponent(active.agentId) + '/tool-policy', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ allow: ['get_current_time', 'mcp__docs__search'], deny: [] }),
    });
    return {
      createStatus: createRes.status,
      created,
      createdText,
      probeStatus: probeRes.status,
      probe,
      probeText,
      policyStatus: patchRes.status,
      policy: await patchRes.json(),
    };
  })()`);
  assert.equal(mcpSetup.createStatus, 201);
  assert.equal(mcpSetup.created.name, 'docs');
  assert.equal(mcpSetup.created.hasToken, true);
  assert.equal(mcpSetup.createdText.includes('browser-mcp-token'), false, '创建响应不得回显令牌');
  assert.equal(mcpSetup.probeStatus, 200);
  assert.equal(mcpSetup.probeText.includes('browser-mcp-token'), false, '探测响应不得回显令牌');
  assert.deepEqual(
    mcpSetup.probe.tools.map((tool) => ({ name: tool.name, remoteName: tool.remoteName, kind: tool.kind })),
    [{ name: 'mcp__docs__search', remoteName: 'search', kind: 'write' }],
  );
  assert.equal(mcpSetup.probe.tools[0].description, '搜索外部文档');
  assert.equal(mcpSetup.policyStatus, 200);
  assert.deepEqual(mcpSetup.policy.tools, ['get_current_time', 'mcp__docs__search']);

  // 允许：等待确认 → 展示参数 JSON 摘要 → 点击允许 → 已完成 → 最终回复完成并清除工具状态
  await cdp.click('.chat-input');
  await cdp.typeText(`${MCP_MARKER} 调用外部工具`);
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  const mcpConfirming = await cdp.waitFor(`(() => {
    const item = document.querySelector('.tool-status-item--confirming[data-tool-name="mcp__docs__search"]');
    if (!item) return null;
    return {
      text: item.querySelector('.tool-status-text')?.textContent ?? '',
      preview: item.querySelector('.tool-confirm-preview')?.textContent ?? '',
      buttons: [...item.querySelectorAll('.tool-confirm-btn')].map((b) => b.textContent.trim()),
    };
  })()`, 15_000, '外部工具等待确认');
  assert.equal(mcpConfirming.text, '等待确认：mcp__docs__search');
  assert.equal(mcpConfirming.preview, '{"q":"浏览器外部检索"}', '外部工具确认预览应展示参数 JSON 摘要');
  assert.deepEqual(mcpConfirming.buttons, ['允许', '拒绝']);
  assert.equal(fakeMcp.calls.length, 0, '确认前不应调用远程 MCP 服务');
  await cdp.click('.tool-status-item--confirming[data-tool-name="mcp__docs__search"] .tool-confirm-btn:not(.btn--ghost)');
  const mcpAllowedDone = await cdp.waitFor(`(() => {
    const item = document.querySelector('.tool-status-item--done[data-tool-name="mcp__docs__search"]');
    return item ? item.querySelector('.tool-status-text')?.textContent ?? '' : null;
  })()`, 15_000, '允许后外部工具完成状态');
  assert.equal(mcpAllowedDone, '已完成：mcp__docs__search');
  await cdp.waitFor(
    '[...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送")) && [...document.querySelectorAll(".msg--assistant .msg-body")].at(-1)?.textContent?.includes("浏览器流式渲染完成")',
    20_000,
    '外部工具确认后最终回复完成',
  );
  assert.equal(await cdp.evaluate('!document.querySelector(\'.tool-status[aria-label="工具调用"]\')'), true, '外部工具对话结束后应清除工具状态');
  assert.equal(fakeMcp.calls.length, 1, '允许后应调用远程 MCP 服务一次');
  assert.deepEqual(fakeMcp.calls[0].params, { name: 'search', arguments: { q: '浏览器外部检索' } });
  assert.equal(fakeMcp.calls[0].headers.authorization, 'Bearer browser-mcp-token');
  assert.equal(
    await cdp.evaluate('document.documentElement.outerHTML.includes("browser-mcp-token")'),
    false,
    '页面内容不得包含 MCP 令牌',
  );

  // 拒绝：等待确认 → 点击拒绝 → 已拒绝 → 不调用远程服务
  await cdp.click('.chat-input');
  await cdp.typeText(`${MCP_DENY_MARKER} 不要调用`);
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  await cdp.waitFor(
    '!!document.querySelector(\'.tool-status-item--confirming[data-tool-name="mcp__docs__search"]\')',
    15_000,
    '第二次外部工具等待确认',
  );
  await cdp.click('.tool-status-item--confirming[data-tool-name="mcp__docs__search"] .tool-confirm-btn.btn--ghost');
  const mcpDeniedStatus = await cdp.waitFor(`(() => {
    const item = document.querySelector('.tool-status-item--denied[data-tool-name="mcp__docs__search"]');
    return item ? item.querySelector('.tool-status-text')?.textContent ?? '' : null;
  })()`, 15_000, '拒绝后外部工具状态');
  assert.equal(mcpDeniedStatus, '已拒绝：mcp__docs__search');
  await cdp.waitFor(
    '[...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送")) && [...document.querySelectorAll(".msg--assistant .msg-body")].at(-1)?.textContent?.includes("浏览器流式渲染完成")',
    20_000,
    '拒绝外部工具后最终回复完成',
  );
  assert.equal(await cdp.evaluate('!document.querySelector(\'.tool-status[aria-label="工具调用"]\')'), true, '拒绝外部工具后应清除工具状态');
  assert.equal(fakeMcp.calls.length, 1, '拒绝确认不应调用远程 MCP 服务');

  // 清理：删除测试 MCP 服务并恢复默认工具策略
  const mcpCleanup = await cdp.evaluate(`(async () => {
    const delRes = await fetch('/api/mcp-servers/${mcpSetup.created.id}', { method: 'DELETE', credentials: 'same-origin' });
    const convRes = await fetch('/api/conversations', { credentials: 'same-origin', cache: 'no-store' });
    const active = (await convRes.json()).conversations[0];
    const patchRes = await fetch('/api/agents/' + encodeURIComponent(active.agentId) + '/tool-policy', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ allow: null, deny: [] }),
    });
    return { del: delRes.status, patch: patchRes.status };
  })()`);
  assert.equal(mcpCleanup.del, 204);
  assert.equal(mcpCleanup.patch, 200);

  // 8.6 记忆管理抽屉：顶栏入口、标签页、新建/删除条目、新建知识页、导入预览与执行、导出
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#chat-drawer")', 10_000, '关闭对话抽屉');
  await cdp.click('.memory-trigger');
  await cdp.waitFor('!!document.querySelector("#memory-drawer")', 10_000, '记忆管理抽屉');
  assert.equal(await cdp.evaluate('document.querySelector("#memory-drawer").getAttribute("role")'), 'dialog');
  assert.equal(await cdp.evaluate('document.querySelector("#memory-drawer").getAttribute("aria-modal")'), 'true');
  assert.equal(await cdp.evaluate('document.activeElement?.getAttribute("aria-label")'), '关闭记忆管理', '初始焦点应在关闭按钮');
  assert.equal(await cdp.evaluate('document.querySelector(".memory-trigger").getAttribute("aria-expanded")'), 'true');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".memory-tab").length'), 6, '记忆管理应有六个标签页');
  await cdp.waitFor(
    'document.querySelector(".memory-body")?.innerText.includes("还没有符合条件的记忆条目")',
    10_000,
    '记忆条目加载',
  );
  // 字号令牌（F-12）：中文表单标签 sans 12px 无字距，列表元信息下限 11px
  const memFieldStyle = await cdp.evaluate(`(() => {
    const span = document.querySelector('.mem-field > span');
    const style = getComputedStyle(span);
    return { size: style.fontSize, family: style.fontFamily, spacing: style.letterSpacing };
  })()`);
  assert.equal(memFieldStyle.size, '12px', '中文表单标签应为 12px');
  assert.ok(!memFieldStyle.family.includes('monospace'), `中文表单标签应为 sans，实际：${memFieldStyle.family}`);
  assert.ok(['0px', 'normal'].includes(memFieldStyle.spacing), `中文表单标签应去字距，实际：${memFieldStyle.spacing}`);
  // 新建并删除记忆条目（确认框）
  await cdp.click('.mem-toolbar .btn:not(.btn--ghost)');
  await cdp.waitFor('!!document.querySelector(".mem-form textarea")', 10_000, '新建记忆表单');
  await cdp.fill('.mem-form textarea', '浏览器测试记忆条目');
  await cdp.click('.mem-form .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector(".mem-list")?.innerText.includes("浏览器测试记忆条目")',
    10_000,
    '新建记忆出现',
  );
  await cdp.click('.mem-item .icon-btn--danger');
  await acceptConfirm(cdp, { title: '删除这条记忆？', body: '删了就找不回来了。', accept: '删除', danger: true });
  await cdp.waitFor('!document.querySelector(".mem-list")', 10_000, '删除记忆后空列表');
  // 知识库标签页：新建知识页
  await cdp.click('#memory-tab-knowledge');
  await cdp.waitFor(
    'document.querySelector(".memory-body")?.innerText.includes("还没有符合条件的知识库页面")',
    10_000,
    '知识库加载',
  );
  await cdp.click('.mem-toolbar .btn:not(.btn--ghost)');
  await cdp.waitFor('!!document.querySelector(".mem-form input.mem-input")', 10_000, '新建知识页表单');
  await cdp.fill('.mem-form input.mem-input', '浏览器测试知识页');
  await cdp.fill('.mem-form textarea', '这是浏览器测试写入的知识正文');
  await cdp.click('.mem-form .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector(".mem-list")?.innerText.includes("浏览器测试知识页")',
    10_000,
    '新建知识页出现',
  );
  // 用户画像标签页（D-062）：编辑 → 保存 → 成功提示与字数 → 关闭重开后回读
  await cdp.click('#memory-tab-profile');
  await cdp.waitFor('!!document.querySelector("#memory-panel-profile textarea.mem-textarea--tall")', 10_000, '用户画像标签');
  await cdp.fill('#memory-panel-profile textarea.mem-textarea--tall', '浏览器测试用户画像：喜欢手冲咖啡', true);
  await cdp.click('#memory-panel-profile .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector("#memory-panel-profile .notice--ok")?.innerText.includes("用户画像已保存")',
    10_000,
    '保存用户画像',
  );
  const profileMeta = await cdp.evaluate(
    'document.querySelector("#memory-panel-profile .mem-form-actions .mem-hint")?.textContent ?? ""',
  );
  assert.ok(profileMeta.includes('/ 20000 字'), `应显示画像字数，实际：${profileMeta}`);
  // 导入导出：预览导入 → 确认执行 → 覆盖更新 → 导出
  importFixtureDir = mkdtempSync(path.join(os.tmpdir(), 'omnilife-browser-import-'));
  mkdirSync(path.join(importFixtureDir, 'workspace'), { recursive: true });
  writeFileSync(path.join(importFixtureDir, 'workspace', 'MEMORY.md'), '# MEMORY.md\n\n- 浏览器导入记忆\n', 'utf8');
  await cdp.click('#memory-tab-io');
  await cdp.waitFor('!!document.querySelector(".mem-section input.mem-input")', 10_000, '导入导出标签');
  await cdp.fill('.mem-section input.mem-input', importFixtureDir);
  await cdp.click('.mem-section .mem-filters .btn[type="submit"]');
  await cdp.waitFor(
    'document.querySelector(".mem-report")?.innerText.includes("预览结果")',
    15_000,
    '导入预览报告',
  );
  const previewText = await cdp.evaluate('document.querySelector(".mem-report").innerText');
  assert.ok(
    previewText.includes('记忆文档') && previewText.includes('创建 1 · 更新 0 · 删除 0 · 跳过 0'),
    `预览报告应显示将创建 1 篇记忆文档，实际：${previewText.slice(0, 200)}`,
  );
  await cdp.click('.mem-section .mem-filters .btn--ghost');
  await acceptConfirm(cdp, { titleIncludes: '导入记忆？', bodyIncludes: '会跳过', accept: '导入', danger: false });
  await cdp.waitFor(
    'document.querySelector(".mem-report")?.innerText.includes("导入结果")',
    15_000,
    '导入执行结果',
  );
  const execText = await cdp.evaluate('document.querySelector(".mem-report").innerText');
  assert.ok(execText.includes('创建 1 · 更新 0 · 删除 0 · 跳过 0'), '执行后应创建 1 篇记忆文档');
  // 覆盖更新（D-062）：勾选覆盖、修改源文件后预览显示更新 1，执行后覆盖已有文档
  writeFileSync(path.join(importFixtureDir, 'workspace', 'MEMORY.md'), '# MEMORY.md\n\n- 浏览器覆盖后的记忆\n', 'utf8');
  await cdp.click('[data-import-overwrite="memory"]');
  await cdp.click('.mem-section .mem-filters .btn[type="submit"]');
  await cdp.waitFor(
    'document.querySelector(".mem-report")?.innerText.includes("预览结果") && document.querySelector(".mem-report")?.innerText.includes("更新 1")',
    15_000,
    '覆盖导入预览',
  );
  const overwritePreview = await cdp.evaluate('document.querySelector(".mem-report").innerText');
  assert.ok(
    overwritePreview.includes('创建 0 · 更新 1 · 删除 0 · 跳过 0'),
    `覆盖预览摘要应显示更新 1，实际：${overwritePreview.slice(0, 200)}`,
  );
  await cdp.click('.mem-section .mem-filters .btn--ghost');
  await acceptConfirm(cdp, { titleIncludes: '覆盖导入记忆？', bodyIncludes: '每日日记仍只增不改', accept: '覆盖导入', danger: true });
  await cdp.waitFor(
    'document.querySelector(".mem-report")?.innerText.includes("导入结果") && document.querySelector(".mem-report")?.innerText.includes("更新 1")',
    15_000,
    '覆盖导入执行',
  );
  await cdp.click('.mem-section .mem-section-head .btn');
  await cdp.waitFor(
    'document.querySelector(".mem-file-list")?.innerText.includes("workspace/MEMORY.md")',
    15_000,
    '导出文件列表',
  );
  const exportText = await cdp.evaluate('document.querySelector(".memory-body").innerText');
  assert.ok(exportText.includes('下载整包（JSON）'), '导出结果应提供整包下载');
  // Esc 关闭并归还焦点到顶栏记忆管理按钮
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#memory-drawer")', 10_000, '关闭记忆管理抽屉');
  assert.equal(
    await cdp.evaluate('document.activeElement?.classList.contains("memory-trigger")'),
    true,
    '关闭后焦点应归还记忆管理按钮',
  );
  // 重新打开记忆抽屉回读用户画像（D-062）
  await cdp.click('.memory-trigger');
  await cdp.waitFor('!!document.querySelector("#memory-drawer")', 10_000, '重新打开记忆管理抽屉');
  await cdp.waitFor(
    '(() => { const el = document.querySelector("#memory-drawer"); return !!el && el.getAnimations({ subtree: true }).every((a) => a.playState === "finished"); })()',
    10_000,
    '记忆管理抽屉入场动画结束',
  );
  await cdp.click('#memory-tab-profile');
  await cdp.waitFor(
    'document.querySelector("#memory-panel-profile textarea.mem-textarea--tall")?.value === "浏览器测试用户画像：喜欢手冲咖啡"',
    10_000,
    '用户画像回读一致',
  );
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#memory-drawer")', 10_000, '再次关闭记忆管理抽屉');
  // 8.58 平台管理抽屉（D-061）：助手 / 技能 / 工具授权 / MCP 服务四个标签页的关键路径
  await cdp.click('.manage-trigger');
  await cdp.waitFor('!!document.querySelector("#manage-drawer")', 10_000, '平台管理抽屉');
  assert.equal(await cdp.evaluate('document.querySelector("#manage-drawer").getAttribute("role")'), 'dialog');
  assert.equal(await cdp.evaluate('document.querySelector("#manage-drawer").getAttribute("aria-modal")'), 'true');
  assert.equal(await cdp.evaluate('document.activeElement?.getAttribute("aria-label")'), '关闭平台管理', '初始焦点应在关闭按钮');
  assert.equal(await cdp.evaluate('document.querySelector(".manage-trigger").getAttribute("aria-expanded")'), 'true');
  assert.equal(await cdp.evaluate('document.querySelectorAll("#manage-drawer .memory-tab").length'), 5, '平台管理应有五个标签页');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-agents")?.innerText.includes("豆沙包")',
    10_000,
    '助手列表加载',
  );
  assert.equal(await cdp.evaluate('document.querySelectorAll("#manage-panel-agents .mem-item").length'), 7, '默认 7 个助手');

  // 新建助手：出现在管理列表与对话助手选择器
  await cdp.click('#manage-panel-agents .mem-toolbar .btn:not(.btn--ghost)');
  await cdp.waitFor('!!document.querySelector(\'#manage-panel-agents input[placeholder="helper"]\')', 10_000, '新建助手表单');
  await cdp.fill('#manage-panel-agents input[placeholder="helper"]', 'browser-helper');
  await cdp.fill('#manage-panel-agents input[placeholder="资料小助手"]', '浏览器助手');
  await cdp.fill('#manage-panel-agents input[placeholder="🧭"]', '🧪');
  await cdp.fill('#manage-panel-agents input[placeholder="靠谱的资料整理助手，帮你把零散记录归档成条目"]', '浏览器测试用的助手');
  await cdp.click('#manage-panel-agents .mem-form .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-agents")?.innerText.includes("浏览器助手")',
    10_000,
    '新建助手出现在管理列表',
  );
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#manage-drawer")', 10_000, '关闭平台管理抽屉');
  assert.equal(
    await cdp.evaluate('document.activeElement?.classList.contains("manage-trigger")'),
    true,
    '关闭后焦点应归还平台管理按钮',
  );
  await cdp.click('.nav-trigger');
  await cdp.waitFor('!!document.querySelector("#chat-drawer")', 10_000, '打开对话抽屉验证助手');
  await cdp.waitFor(
    '[...document.querySelectorAll(".agent-chip-name")].some((el) => el.textContent.includes("浏览器助手"))',
    10_000,
    '新助手出现在对话助手选择器',
  );
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#chat-drawer")', 10_000, '关闭对话抽屉');

  // 工具授权：选中新助手，默认策略下只读勾选、写入不可勾；切自定义勾选 save_memory 并保存，再恢复默认
  await cdp.click('.manage-trigger');
  await cdp.waitFor('!!document.querySelector("#manage-drawer")', 10_000, '重新打开平台管理');
  await cdp.click('#manage-tab-tools');
  await cdp.waitFor(
    'document.querySelectorAll("#manage-panel-tools .manage-tool-option").length === 7',
    10_000,
    '可注册工具清单加载',
  );
  const helperId = await cdp.evaluate(`(() => {
    const select = document.querySelector('#manage-panel-tools select');
    const option = [...select.options].find((item) => item.textContent.includes('浏览器助手'));
    if (!option) return '';
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return option.value;
  })()`);
  assert.ok(helperId, '工具授权助手选择器应包含新助手');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-tools .mem-form h3")?.innerText.includes("浏览器助手")',
    10_000,
    '工具授权加载新助手',
  );
  const defaultState = await cdp.evaluate(`(() => {
    const readBox = document.querySelector('#manage-panel-tools .manage-tool-option[data-tool-name="read_skill"] input');
    const writeBox = document.querySelector('#manage-panel-tools .manage-tool-option[data-tool-name="save_memory"] input');
    return { readChecked: readBox.checked, writeChecked: writeBox.checked, writeDisabled: writeBox.disabled };
  })()`);
  assert.equal(defaultState.readChecked, true, '默认策略只读工具应勾选');
  assert.equal(defaultState.writeChecked, false, '默认策略写入工具不应勾选');
  assert.equal(defaultState.writeDisabled, true, '默认策略下工具勾选不可编辑');
  await cdp.click('#manage-panel-tools .mem-checkboxes label:nth-child(2) input');
  await cdp.click('#manage-panel-tools .manage-tool-option[data-tool-name="save_memory"] input');
  await cdp.click('#manage-panel-tools .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-tools .notice--ok")?.innerText.includes("当前助手可用 4 个工具")',
    10_000,
    '保存自定义工具授权',
  );
  await cdp.click('#manage-panel-tools .mem-form-actions .btn--ghost');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-tools .notice--ok")?.innerText.includes("已恢复默认策略")',
    10_000,
    '恢复默认策略',
  );

  // 技能：新建 → 停用 → 编辑回读正文 → 删除
  await cdp.click('#manage-tab-skills');
  await cdp.waitFor('!!document.querySelector("#manage-panel-skills .mem-toolbar .btn:not(.btn--ghost)")', 10_000, '技能标签页');
  await cdp.click('#manage-panel-skills .mem-toolbar .btn:not(.btn--ghost)');
  await cdp.waitFor('!!document.querySelector(\'#manage-panel-skills input[placeholder="coffee-notes"]\')', 10_000, '新建技能表单');
  await cdp.fill('#manage-panel-skills input[placeholder="coffee-notes"]', 'browser-skill');
  await cdp.fill('#manage-panel-skills input[placeholder="咖啡笔记整理"]', '浏览器技能');
  await cdp.fill('#manage-panel-skills textarea[placeholder="整理咖啡相关的笔记与冲煮记录"]', '浏览器技能描述');
  await cdp.fill('#manage-panel-skills textarea[placeholder="写下技能的工作流步骤…"]', '浏览器技能正文');
  await cdp.click('#manage-panel-skills .mem-form .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector(\'#manage-panel-skills [data-skill-slug="browser-skill"]\')?.innerText.includes("浏览器技能")',
    10_000,
    '新建技能出现在列表',
  );
  await cdp.click('button[aria-label="停用技能：浏览器技能"]');
  await cdp.waitFor(
    'document.querySelector(\'#manage-panel-skills [data-skill-slug="browser-skill"]\')?.innerText.includes("已停用")',
    10_000,
    '技能停用',
  );
  await cdp.click('button[aria-label="编辑技能：浏览器技能"]');
  await cdp.waitFor(
    'document.querySelector(\'#manage-panel-skills textarea[placeholder="写下技能的工作流步骤…"]\')?.value.includes("浏览器技能正文")',
    10_000,
    '编辑技能回读正文',
  );
  await cdp.click('#manage-panel-skills .mem-form-actions .btn--ghost');
  await cdp.waitFor('!document.querySelector("#manage-panel-skills .mem-form")', 10_000, '收起技能表单');
  await cdp.click('button[aria-label="删除技能：浏览器技能"]');
  await acceptConfirm(cdp, { title: '删除技能「浏览器技能」？', accept: '删除', danger: true });
  await cdp.waitFor('!document.querySelector(\'[data-skill-slug="browser-skill"]\')', 10_000, '删除技能');

  // MCP 服务：新建（含令牌，不回显）→ 探测工具 → 编辑清除令牌 → 删除
  await cdp.click('#manage-tab-mcp');
  await cdp.waitFor('!!document.querySelector("#manage-panel-mcp .mem-toolbar .btn:not(.btn--ghost)")', 10_000, 'MCP 标签页');
  await cdp.click('#manage-panel-mcp .mem-toolbar .btn:not(.btn--ghost)');
  await cdp.waitFor('!!document.querySelector(\'#manage-panel-mcp input[placeholder="docs"]\')', 10_000, '新建 MCP 表单');
  await cdp.fill('#manage-panel-mcp input[placeholder="docs"]', 'browsermcp');
  await cdp.fill('#manage-panel-mcp input[placeholder="https://example.com/mcp"]', fakeMcp.url);
  await cdp.fill('#manage-panel-mcp input[type="password"]', 'browser-ui-token');
  await cdp.click('#manage-panel-mcp .mem-form .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector(\'#manage-panel-mcp [data-mcp-name="browsermcp"]\')?.innerText.includes("已保存令牌")',
    10_000,
    '新建 MCP 服务并显示已保存令牌',
  );
  assert.equal(
    await cdp.evaluate('document.documentElement.outerHTML.includes("browser-ui-token")'),
    false,
    '页面不得回显 MCP 令牌',
  );
  await cdp.click('button[aria-label="探测工具：browsermcp"]');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-mcp .manage-probe-list")?.innerText.includes("mcp__browsermcp__search")',
    10_000,
    '探测返回命名空间工具',
  );
  const probeText = await cdp.evaluate('document.querySelector("#manage-panel-mcp .manage-probe-list").innerText');
  assert.ok(probeText.includes('搜索外部文档'), `探测工具应展示远程说明，实际：${probeText.slice(0, 120)}`);
  assert.equal(
    await cdp.evaluate('document.documentElement.outerHTML.includes("browser-ui-token")'),
    false,
    '探测后页面仍不得出现 MCP 令牌',
  );
  await cdp.click('button[aria-label="编辑 MCP 服务：browsermcp"]');
  await cdp.waitFor(
    '[...document.querySelectorAll("#manage-panel-mcp label.mem-check")].some((el) => el.textContent.includes("清除已保存的令牌"))',
    10_000,
    '编辑 MCP 表单出现清除令牌选项',
  );
  const cleared = await cdp.evaluate(`(() => {
    const label = [...document.querySelectorAll('#manage-panel-mcp label.mem-check')].find((el) => el.textContent.includes('清除已保存的令牌'));
    label?.querySelector('input')?.click();
    return Boolean(label);
  })()`);
  assert.equal(cleared, true);
  await cdp.click('#manage-panel-mcp .mem-form .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector(\'#manage-panel-mcp [data-mcp-name="browsermcp"]\')?.innerText.includes("无令牌")',
    10_000,
    '清除 MCP 令牌',
  );
  await cdp.click('button[aria-label="删除 MCP 服务：browsermcp"]');
  await acceptConfirm(cdp, { title: '删除 MCP 服务「browsermcp」？', accept: '删除', danger: true });
  await cdp.waitFor('!document.querySelector(\'[data-mcp-name="browsermcp"]\')', 10_000, '删除 MCP 服务');

  // 停用测试助手（保留记录，不硬删），关闭抽屉并归还焦点
  await cdp.click('#manage-tab-agents');
  await cdp.waitFor(
    '!!document.querySelector(\'[data-agent-slug="browser-helper"]\')',
    10_000,
    '回到助手标签页',
  );
  await cdp.click('button[aria-label="停用助手：浏览器助手"]');
  await acceptConfirm(cdp, { title: '停用「浏览器助手」？', bodyIncludes: '历史会话和记忆都会保留', accept: '停用', danger: false });
  await cdp.waitFor(
    'document.querySelector(\'[data-agent-slug="browser-helper"]\')?.innerText.includes("已停用")',
    10_000,
    '停用测试助手',
  );
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#manage-drawer")', 10_000, '关闭平台管理抽屉');
  assert.equal(
    await cdp.evaluate('document.activeElement?.classList.contains("manage-trigger")'),
    true,
    '关闭后焦点应归还平台管理按钮',
  );

  // 8.59 定时任务与站内收件箱（D-063）：新建任务、立即运行投递收件箱；顶栏未读数与收件箱标为已读
  await cdp.click('.manage-trigger');
  await cdp.waitFor('!!document.querySelector("#manage-drawer")', 10_000, '打开平台管理（定时任务）');
  await sleep(400);
  await cdp.click('#manage-tab-tasks');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-tasks")?.innerText.includes("还没有定时任务")',
    10_000,
    '定时任务空态',
  );
  await cdp.click('#manage-panel-tasks .mem-toolbar .btn:not(.btn--ghost)');
  await cdp.waitFor('!!document.querySelector(\'#manage-panel-tasks input[placeholder="每日简报"]\')', 10_000, '新建任务表单');
  await cdp.fill('#manage-panel-tasks input[placeholder="每日简报"]', '浏览器测试任务');
  await cdp.fill('#manage-panel-tasks textarea', '总结昨天的工作，列出今天的三个重点。');
  // 定时任务执行增强（D-067）：表单填写模型覆盖与失败自动重试次数
  await cdp.fill('#manage-panel-tasks input[placeholder="留空使用默认模型"]', 'browser-custom-model');
  const retrySelected = await cdp.evaluate(`(() => {
    const select = Array.from(document.querySelectorAll('#manage-panel-tasks .mem-form select')).find((item) => item.closest('label')?.textContent?.includes('失败自动重试'));
    if (!select) return null;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, '2');
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value;
  })()`);
  assert.equal(retrySelected, '2', '应选择失败自动重试 2 次');
  await cdp.click('#manage-panel-tasks .mem-form .mem-form-actions .btn:not(.btn--ghost)');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-tasks")?.innerText.includes("定时任务已创建")',
    10_000,
    '任务创建提示',
  );
  await cdp.waitFor(
    'document.querySelector("#manage-panel-tasks")?.innerText.includes("浏览器测试任务")',
    10_000,
    '新建任务出现在列表',
  );
  const taskListText = await cdp.evaluate('document.querySelector("#manage-panel-tasks")?.innerText ?? ""');
  assert.equal(taskListText.includes('模型：browser-custom-model'), true, '任务列表应展示模型覆盖');
  assert.equal(taskListText.includes('失败自动重试 2 次'), true, '任务列表应展示失败自动重试次数');
  assert.equal(
    await cdp.evaluate('document.querySelectorAll("#manage-panel-tasks .mem-item").length'),
    1,
    '任务列表应有一条',
  );
  await cdp.click('button[aria-label="立即运行任务：浏览器测试任务"]');
  await cdp.waitFor(
    'document.querySelector("#manage-panel-tasks")?.innerText.includes("已运行「浏览器测试任务」")',
    15_000,
    '任务手动运行成功提示',
  );
  await cdp.waitFor(
    'document.querySelector("#manage-panel-tasks")?.innerText.includes("已完成")',
    10_000,
    '任务最近执行状态',
  );
  await cdp.click('button[aria-label="编辑任务：浏览器测试任务"]');
  await cdp.waitFor('!!document.querySelector(\'#manage-panel-tasks input[placeholder="留空使用默认模型"]\')', 10_000, '编辑任务表单');
  const editFormValues = await cdp.evaluate(`(() => {
    const modelInput = document.querySelector('#manage-panel-tasks input[placeholder="留空使用默认模型"]');
    const retrySelect = Array.from(document.querySelectorAll('#manage-panel-tasks .mem-form select')).find((item) => item.closest('label')?.textContent?.includes('失败自动重试'));
    return { model: modelInput?.value ?? null, retry: retrySelect?.value ?? null };
  })()`);
  assert.deepEqual(editFormValues, { model: 'browser-custom-model', retry: '2' }, '编辑表单应回填模型覆盖与重试次数');
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#manage-drawer")', 10_000, '关闭平台管理（定时任务）');
  await cdp.waitFor(
    'document.querySelector(".inbox-trigger .inbox-badge")?.textContent.trim() === "1"',
    10_000,
    '收件箱未读数徽标',
  );
  await cdp.click('.inbox-trigger');
  await cdp.waitFor('!!document.querySelector("#inbox-drawer")', 10_000, '收件箱抽屉');
  assert.equal(await cdp.evaluate('document.querySelector("#inbox-drawer").getAttribute("role")'), 'dialog');
  assert.equal(await cdp.evaluate('document.querySelector("#inbox-drawer").getAttribute("aria-modal")'), 'true');
  assert.equal(
    await cdp.evaluate('document.activeElement?.getAttribute("aria-label")'),
    '关闭收件箱',
    '收件箱初始焦点应在关闭按钮',
  );
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-item")?.innerText.includes("定时任务：浏览器测试任务")',
    10_000,
    '收件箱条目加载',
  );
  assert.equal(await cdp.evaluate('document.querySelectorAll("#inbox-drawer .inbox-item").length'), 1, '收件箱应有一条投递');
  const inboxText = await cdp.evaluate('document.querySelector("#inbox-drawer").innerText');
  assert.equal(inboxText.includes('浏览器定时任务回复：今天的简报。'), true, '收件箱应展示任务回复内容');
  assert.equal(inboxText.includes('1 条未读'), true, '收件箱应展示未读数');
  await cdp.click('#inbox-drawer button[aria-label="标为已读：定时任务：浏览器测试任务"]');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-item")?.innerText.includes("已读")',
    10_000,
    '收件箱条目标为已读',
  );
  await cdp.waitFor('document.querySelector("#inbox-drawer")?.innerText.includes("没有未读")', 10_000, '未读数清零');
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#inbox-drawer")', 10_000, '关闭收件箱抽屉');
  assert.equal(
    await cdp.evaluate('document.activeElement?.classList.contains("inbox-trigger")'),
    true,
    '关闭后焦点应归还收件箱按钮',
  );
  assert.equal(
    await cdp.evaluate('!!document.querySelector(".inbox-trigger .inbox-badge")'),
    false,
    '无未读时不显示徽标',
  );

  // 8.59b 收件箱增强（D-065）：/inbox 直达、关键词搜索与清空、删除确认与空态
  await cdp.navigate(`${webOrigin}/inbox`);
  await cdp.waitFor('!!document.querySelector("#inbox-drawer")', 10_000, '/inbox 直达打开收件箱抽屉');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-item")?.innerText.includes("定时任务：浏览器测试任务")',
    10_000,
    '/inbox 收件箱条目加载',
  );
  assert.equal(
    await cdp.evaluate('document.querySelector("#inbox-drawer .inbox-item")?.innerText.includes("已读")'),
    true,
    '/inbox 直达应展示已读条目',
  );
  await cdp.fill('#inbox-drawer input[aria-label="搜索收件箱"]', '不存在的关键词');
  await cdp.click('#inbox-drawer .inbox-search-btn');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer")?.innerText.includes("没有找到匹配的收件箱内容。")',
    10_000,
    '收件箱搜索无结果空态',
  );
  assert.equal(
    await cdp.evaluate('document.querySelectorAll("#inbox-drawer .inbox-item").length'),
    0,
    '搜索无结果不显示条目',
  );
  await cdp.click('#inbox-drawer .inbox-clear-btn');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-item")?.innerText.includes("定时任务：浏览器测试任务")',
    10_000,
    '清空搜索恢复收件箱列表',
  );
  await cdp.click('#inbox-drawer button[aria-label="删除：定时任务：浏览器测试任务"]');
  await acceptConfirm(cdp, { title: '删除这条收件箱内容？', body: '删了就找不回来了。', accept: '删除', danger: true });
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer")?.innerText.includes("收件箱是空的。")',
    10_000,
    '删除收件箱条目后空态',
  );
  assert.equal(
    await cdp.evaluate('document.querySelector("#inbox-drawer")?.innerText.includes("已删除。")'),
    true,
    '删除收件箱条目成功提示',
  );
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#inbox-drawer")', 10_000, '关闭 /inbox 抽屉');
  assert.equal(await cdp.evaluate('window.location.pathname'), '/', '/inbox 关闭后回到首页路径');
  assert.equal(
    await cdp.evaluate('document.activeElement?.classList.contains("inbox-trigger")'),
    true,
    '/inbox 关闭后焦点应归还收件箱按钮',
  );

  // 8.59c 收件箱批量操作、任务筛选与导出（D-066）：任务筛选下拉、导出、全选与勾选删除、清空收件箱
  const bulkSeed = await cdp.evaluate(`(async () => {
    const created = await fetch('/api/scheduled-tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ name: '浏览器批量任务', prompt: '整理今天的待办', schedule: '0 9 * * *', delivery: 'inbox' }),
    });
    const task = (await created.json()).task;
    const runUrl = '/api/scheduled-tasks/' + encodeURIComponent(task.id) + '/run';
    const first = await (await fetch(runUrl, { method: 'POST', credentials: 'same-origin' })).json();
    const second = await (await fetch(runUrl, { method: 'POST', credentials: 'same-origin' })).json();
    return { taskId: task.id, taskName: task.name, firstId: first.run.inboxItemId, secondId: second.run.inboxItemId };
  })()`);
  assert.ok(bulkSeed.taskId && bulkSeed.firstId && bulkSeed.secondId, '浏览器批量任务应生成两条收件箱投递');
  await cdp.navigate(`${webOrigin}/inbox`);
  await cdp.waitFor(
    'document.querySelectorAll("#inbox-drawer .inbox-item").length === 2',
    10_000,
    '批量任务两条投递加载',
  );
  assert.equal(
    await cdp.evaluate('document.querySelector("#inbox-drawer #inbox-adv-filters")?.hasAttribute("hidden")'),
    true,
    '收件箱高级筛选默认折叠',
  );
  await cdp.click('#inbox-drawer .inbox-filter-toggle');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer #inbox-adv-filters")?.hasAttribute("hidden") === false',
    10_000,
    '展开收件箱高级筛选',
  );
  const filterOptions = await cdp.evaluate(`(() => {
    const select = document.querySelector('#inbox-drawer select[aria-label="按任务筛选"]');
    if (!select) return null;
    return Array.from(select.options).map((option) => ({ value: option.value, label: option.textContent }));
  })()`);
  assert.ok(filterOptions, '收件箱应有任务筛选下拉');
  assert.ok(filterOptions.some((option) => option.value === 'all' && option.label === '全部任务'), '任务筛选应有全部任务');
  assert.ok(
    filterOptions.some((option) => option.value === 'none' && option.label === '来自已删除的任务'),
    '任务筛选应有来自已删除的任务',
  );
  assert.ok(
    filterOptions.some((option) => option.value === bulkSeed.taskId && option.label === '浏览器批量任务'),
    '任务筛选应列出已有任务',
  );
  const selectInboxFilter = async (value) => {
    await cdp.evaluate(`(() => {
      const select = document.querySelector('#inbox-drawer select[aria-label="按任务筛选"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, ${JSON.stringify(value)});
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  };
  await selectInboxFilter('none');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer")?.innerText.includes("没有找到匹配的收件箱内容。")',
    10_000,
    '按任务筛选无匹配空态',
  );
  await selectInboxFilter(bulkSeed.taskId);
  await cdp.waitFor(
    'document.querySelectorAll("#inbox-drawer .inbox-item").length === 2',
    10_000,
    '按任务筛选恢复两条',
  );
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-filter-toggle")?.textContent?.includes("筛选（1）")',
    10_000,
    '筛选开关显示已应用数量',
  );
  await cdp.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  await cdp.click('#inbox-drawer .inbox-export-btn');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer")?.innerText.includes("已导出 2 条收件箱内容。")',
    10_000,
    '导出收件箱提示',
  );
  await cdp.click('#inbox-drawer input[aria-label="全选已加载的收件箱内容"]');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-bulk-delete-btn")?.textContent.includes("删除选中（2）")',
    10_000,
    '全选已加载',
  );
  await cdp.click('#inbox-drawer input[aria-label="全选已加载的收件箱内容"]');
  await cdp.waitFor('!document.querySelector("#inbox-drawer .inbox-bulk-delete-btn")', 10_000, '取消全选');
  await cdp.click('#inbox-drawer .inbox-item-check');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-bulk-delete-btn")?.textContent.includes("删除选中（1）")',
    10_000,
    '勾选一条收件箱内容',
  );
  await cdp.click('#inbox-drawer .inbox-bulk-delete-btn');
  await acceptConfirm(cdp, { title: '删除选中的 1 条收件箱内容？', accept: '删除', danger: true });
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer")?.innerText.includes("已删除 1 条。")',
    10_000,
    '批量删除提示',
  );
  await cdp.waitFor(
    'document.querySelectorAll("#inbox-drawer .inbox-item").length === 1',
    10_000,
    '批量删除后剩一条',
  );
  await selectInboxFilter('all');
  await cdp.waitFor(
    'document.querySelectorAll("#inbox-drawer .inbox-item").length === 1',
    10_000,
    '切回全部任务仍剩一条',
  );
  await cdp.click('#inbox-drawer .inbox-clear-all-btn');
  await acceptConfirm(cdp, { title: '清空收件箱？', body: '所有内容删了就找不回来了。', accept: '清空收件箱', danger: true });
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer")?.innerText.includes("收件箱是空的。")',
    10_000,
    '清空收件箱后空态',
  );
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer")?.innerText.includes("已清空收件箱。")',
    10_000,
    '清空收件箱提示',
  );
  assert.equal(
    await cdp.evaluate('document.querySelector("#inbox-drawer .inbox-clear-all-btn")?.disabled'),
    true,
    '收件箱为空时清空按钮应禁用',
  );
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#inbox-drawer")', 10_000, '关闭批量操作后的收件箱抽屉');
  assert.equal(await cdp.evaluate('window.location.pathname'), '/', '批量操作后关闭 /inbox 回到首页');

  // 8.59d 收件箱时间范围筛选与关键词高亮（D-068）：datetime-local 输入、顺序校验、空态、清空条件与 <mark> 高亮
  const filterSeed = await cdp.evaluate(`(async () => {
    const created = await fetch('/api/scheduled-tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ name: '浏览器简报任务', prompt: '整理今天的待办', schedule: '0 9 * * *', delivery: 'inbox' }),
    });
    const task = (await created.json()).task;
    const run = await (await fetch('/api/scheduled-tasks/' + encodeURIComponent(task.id) + '/run', {
      method: 'POST',
      credentials: 'same-origin',
    })).json();
    return { taskId: task.id, inboxItemId: run.run.inboxItemId };
  })()`);
  assert.ok(filterSeed.taskId && filterSeed.inboxItemId, '筛选测试应生成一条收件箱投递');
  await cdp.navigate(`${webOrigin}/inbox`);
  await cdp.waitFor('document.querySelectorAll("#inbox-drawer .inbox-item").length === 1', 10_000, '筛选测试条目加载');
  await cdp.click('#inbox-drawer .inbox-filter-toggle');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer #inbox-adv-filters")?.hasAttribute("hidden") === false',
    10_000,
    '展开筛选时间范围',
  );
  const setInboxInput = async (ariaLabel, value) => {
    await cdp.evaluate(`(() => {
      const input = document.querySelector('#inbox-drawer input[aria-label=${JSON.stringify(ariaLabel)}]');
      if (!input) throw new Error('找不到输入框 ' + ${JSON.stringify(ariaLabel)});
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    // 原生 input 事件触发的受控状态提交可能排在后续任务里，等提交落进 DOM 再继续（踩坑 #24）
    await cdp.settle();
  };
  // 关键词高亮：标题与正文中的「简报」都被包进 <mark class="inbox-highlight">
  await setInboxInput('搜索收件箱', '简报');
  // 高亮随 appliedQuery 的提交立即渲染，此时请求仍在进行、搜索按钮处于 loading 禁用态；
  // 不等本轮请求完成就继续下一步，后续点击会被 disabled 按钮吞掉（踩坑 #24）。
  await cdp.evaluate('performance.clearResourceTimings()');
  await cdp.click('#inbox-drawer .inbox-search-btn');
  await cdp.waitFor(
    'performance.getEntriesByType("resource").some((entry) => entry.name.includes("/api/inbox?") && entry.name.includes("q=")) && document.querySelector("#inbox-drawer .inbox-search-btn")?.disabled === false',
    10_000,
    '关键词搜索请求完成',
  );
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-item-title mark.inbox-highlight")?.textContent === "简报" && document.querySelector("#inbox-drawer .inbox-content mark.inbox-highlight")?.textContent === "简报"',
    10_000,
    '标题与正文关键词高亮',
  );
  // 开始时间设为未来：无匹配空态
  await setInboxInput('开始时间', '2030-01-01T00:00');
  await cdp.click('#inbox-drawer .inbox-search-btn');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer")?.innerText.includes("没有找到匹配的收件箱内容。")',
    10_000,
    '时间范围无匹配空态',
  );
  // 开始时间晚于结束时间：前端校验提示且不请求
  await setInboxInput('开始时间', '2030-01-02T00:00');
  await setInboxInput('结束时间', '2030-01-01T00:00');
  await cdp.click('#inbox-drawer .inbox-search-btn');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-form-error")?.textContent.includes("开始时间不能晚于结束时间。")',
    10_000,
    '时间范围顺序校验提示',
  );
  // 清空条件：时间输入清空、恢复全部条目且高亮消失
  await cdp.click('#inbox-drawer .inbox-clear-btn');
  await cdp.waitFor(
    'document.querySelector("#inbox-drawer .inbox-item-title mark.inbox-highlight") === null && document.querySelectorAll("#inbox-drawer .inbox-item").length === 1',
    10_000,
    '清空条件后恢复全部且取消高亮',
  );
  const clearedRange = await cdp.evaluate(`(() => {
    const from = document.querySelector('#inbox-drawer input[aria-label="开始时间"]');
    const to = document.querySelector('#inbox-drawer input[aria-label="结束时间"]');
    const query = document.querySelector('#inbox-drawer input[aria-label="搜索收件箱"]');
    return { from: from?.value ?? null, to: to?.value ?? null, query: query?.value ?? null };
  })()`);
  assert.deepEqual(clearedRange, { from: '', to: '', query: '' }, '清空条件应重置时间与关键词输入');
  await cdp.pressKey('Escape');
  await cdp.waitFor('!document.querySelector("#inbox-drawer")', 10_000, '关闭筛选测试收件箱抽屉');
  await cdp.evaluate(`(async () => {
    await fetch('/api/inbox/clear', { method: 'POST', credentials: 'same-origin' });
    await fetch('/api/scheduled-tasks/' + encodeURIComponent(${JSON.stringify(filterSeed.taskId)}), {
      method: 'DELETE',
      credentials: 'same-origin',
    });
  })()`);

  // 重新打开对话抽屉，供后续窄屏用例使用
  await cdp.click('.nav-trigger');
  await cdp.waitFor('!!document.querySelector("#chat-drawer")', 10_000, '重新打开对话抽屉');
  await cdp.waitFor('!!document.querySelector(".chat-side-head .btn--small")', 10_000, '会话侧栏');
  await cdp.waitFor('!!document.querySelector(".conv-list")', 10_000, '上下文测试会话列表加载');

  // 8.60 上下文超限提示（D-064）：小预算 API 下新建会话发两轮，第二轮裁剪较早消息后展示提示
  apiService.kill('SIGTERM');
  await new Promise((resolve) => apiService.once('exit', () => resolve()));
  apiService = spawnService('api', process.execPath, [path.join(apiDir, 'dist', 'main.js')], {
    cwd: apiDir,
    env: {
      ...apiBaseEnv,
      CONTEXT_HISTORY_BUDGET_CHARS: '20',
      CONTEXT_SUMMARY_THRESHOLD_CHARS: '0',
    },
  });
  await waitFor(`${apiOrigin}/api/health`, 20_000, '上下文提示 API');
  await cdp.click('.chat-side-head .btn--small');
  await cdp.waitFor(
    'document.querySelector(".conv-select")?.textContent?.includes("新会话") && document.querySelectorAll(".msg").length === 0 && !!document.querySelector(".chat-input")',
    10_000,
    '新建上下文测试会话',
  );
  const contextLongPrompt = `这是一条很长的开场消息：${'内容'.repeat(20)}`;
  await cdp.click('.chat-input');
  await cdp.typeText(contextLongPrompt);
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  await cdp.waitFor(
    'document.querySelectorAll(".msg--assistant").length === 1 && [...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送"))',
    20_000,
    '上下文测试首轮回复',
  );
  await cdp.click('.chat-input');
  await cdp.typeText('第二条');
  await cdp.evaluate('document.querySelector(".chat-input").focus()');
  await cdp.pressKey('Enter');
  await cdp.waitFor(
    'document.querySelectorAll(".msg--user").length === 2 && [...document.querySelectorAll(".chat-composer-row .btn")].some((b) => b.textContent.includes("发送"))',
    20_000,
    '上下文测试第二轮回复',
  );
  await cdp.waitFor(
    'document.querySelector(".chat-context-notice")?.innerText.includes("较早的 1 条消息没有带入上下文。")',
    10_000,
    '上下文超限提示',
  );
  const contextNoticeText = await cdp.evaluate('document.querySelector(".chat-context-notice")?.innerText ?? ""');
  assert.equal(contextNoticeText.includes('这段对话有点长了'), true, '上下文提示应说明对话过长');
  assert.equal(contextNoticeText.includes('CONTEXT_'), false, '提示不得暴露内部配置名');

  // 9. 窄屏视口：会话列表按钮不被主区覆盖（真实浏览器命中检查，防止响应式布局回归）
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 1, mobile: false,
  });
  await sleep(300);
  // 窄屏下抽屉整体滚动：重开抽屉会自动滚到最新消息，先把滚动容器回到顶部再检查侧栏按钮命中
  await cdp.evaluate(`(() => {
    const shell = document.querySelector('.chat-drawer .chat-shell');
    if (shell) shell.scrollTop = 0;
  })()`);
  await sleep(100);
  const narrowHit = await cdp.evaluate(`(() => {
    const el = document.querySelector('.chat-side-head .btn--small');
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { inside: el === hit || el.contains(hit), hit: hit?.className ?? null };
  })()`);
  assert.equal(narrowHit.inside, true, `窄屏下新建会话按钮应可点击（实际命中 ${narrowHit.hit}）`);
  assert.equal(
    await cdp.evaluate('getComputedStyle(document.querySelector(".chat-drawer .chat-side-body")).display'),
    'none',
    '窄屏下会话列表默认折叠',
  );
  const firstMsgTop = await cdp.evaluate(`(() => {
    const el = document.querySelector('.chat-drawer .msg');
    return el ? el.getBoundingClientRect().top : null;
  })()`);
  assert.ok(firstMsgTop !== null && firstMsgTop <= 300, `窄屏下首条消息应在首屏（顶部 y=${firstMsgTop}）`);
  await cdp.click('.chat-drawer .chat-side-toggle');
  await cdp.waitFor(
    'getComputedStyle(document.querySelector(".chat-drawer .chat-side-body")).display !== "none" && document.querySelector(".chat-drawer .chat-side-toggle")?.getAttribute("aria-expanded") === "true"',
    10_000,
    '窄屏下展开会话列表',
  );
  await cdp.send('Emulation.clearDeviceMetricsOverride');

  // 10. 后端故障语义：API 不可用时显示服务不可用，而不是伪装成登录失效
  apiService.kill('SIGTERM');
  await sleep(500);
  await cdp.navigate(`${webOrigin}/`);
  // 等待条件只认故障提示本身；加入「欢迎回来」会让后端故障被误判为已通过，再靠后续断言兜底
  await cdp.waitFor('document.body.innerText.includes("服务暂时不可用")', 20_000, '后端故障页面');
  const outageText = await cdp.evaluate('document.body.innerText');
  assert.ok(outageText.includes('服务暂时不可用'), `API 故障应显示服务不可用，实际：${outageText.slice(0, 200)}`);
  assert.equal(outageText.includes('你的登录还在'), true, '故障提示应说明登录状态仍在');
  assert.equal(outageText.includes('无需重新登录'), false, '故障提示不再用解释性表达');
  assert.ok(outageText.includes('后端暂时没响应'), `故障提示应为错误矩阵目标文案，实际：${outageText.slice(0, 120)}`);
  assert.equal(await cdp.evaluate('location.pathname'), '/', 'API 故障不应重定向到登录页');

  assert.equal(cdp.nativeDialogs.length, 0, `全程不应触发浏览器原生对话框，实际：${JSON.stringify(cdp.nativeDialogs)}`);
  const apiOutput = apiService.getOutput();
  const webOutput = webService.getOutput();
  assert.equal(apiOutput.includes(ADMIN_PASSWORD), false, 'API 日志不得包含管理员密码');
  assert.equal(apiOutput.includes(MODEL_API_KEY), false, 'API 日志不得包含模型 Key');
  assert.equal(apiOutput.includes('browser-mcp-token'), false, 'API 日志不得包含 MCP 令牌');
  assert.equal(webOutput.includes(ADMIN_PASSWORD), false, 'Web 日志不得包含管理员密码');
  assert.ok(fakeUpstream.requests.length >= 2, '替身上游应收到至少两次流式请求');

  console.log('浏览器 E2E 通过：登录、抽屉开关与焦点圈闭、流式渲染、停止生成与部分保留、重命名、删除、助手切换、工具状态展示、写入工具确认交互、外部工具确认交互、记忆管理、平台管理、定时任务与收件箱、收件箱直达与搜索、定时任务执行增强、收件箱批量操作与时间范围筛选高亮、上下文超限提示、后端故障提示');
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  cdp?.close();
  killChildren();
  fakeUpstream?.close();
  fakeMcp?.close();
  if (chromeDir) {
    // Chrome 退出后清理临时 user-data-dir（文件为本脚本创建，不属于用户目录）
    await sleep(300);
    try {
      rmSync(chromeDir, { recursive: true, force: true });
    } catch {
      console.warn(`[browser-e2e] 临时浏览器目录未能清理：${chromeDir}`);
    }
  }
  if (importFixtureDir) {
    try {
      rmSync(importFixtureDir, { recursive: true, force: true });
    } catch {
      console.warn(`[browser-e2e] 临时导入夹具未能清理：${importFixtureDir}`);
    }
  }
}
