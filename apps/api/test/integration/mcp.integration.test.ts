import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { SseParser } from '@omnilife/shared';
import {
  cookiePair,
  loginAsAdmin,
  request,
  resetDatabase,
  startTestApp,
  TestContext,
} from './helpers';

const API_KEY = 'sk-fake-mcp-secret-12345678';
const MODEL_NAME = 'fake-mcp-model';

interface FakeToolCall {
  id: string;
  name: string;
  arguments: string;
}

interface FakeStep {
  content?: string[];
  toolCalls?: FakeToolCall[];
}

interface RecordedRequest {
  url: string;
  method: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown> | null;
}

interface FakeUpstream {
  baseUrl: string;
  state: { steps: FakeStep[]; defaultStep: FakeStep; requests: RecordedRequest[] };
  close(): Promise<void>;
}

async function startFakeUpstream(): Promise<FakeUpstream> {
  const state = {
    steps: [] as FakeStep[],
    defaultStep: { content: ['你好', '世界'] } as FakeStep,
    requests: [] as RecordedRequest[],
  };
  const openSockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body: Record<string, unknown> | null = null;
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      } catch {
        body = null;
      }
      state.requests.push({ url: req.url ?? '', method: req.method ?? '', headers: req.headers, body });
      const step = state.steps.shift() ?? state.defaultStep;
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      for (const text of step.content ?? []) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      }
      const calls = step.toolCalls ?? [];
      calls.forEach((call, index) => {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index, id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
      });
      if (calls.length > 0) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    });
  });
  server.on('connection', (socket) => {
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    state,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface McpRecorded {
  method: string;
  headers: http.IncomingHttpHeaders;
  params: Record<string, unknown>;
}

interface FakeMcpServer {
  url: string;
  state: { requests: McpRecorded[]; calls: McpRecorded[] };
  close(): Promise<void>;
}

async function startFakeMcpServer(): Promise<FakeMcpServer> {
  const state: FakeMcpServer['state'] = { requests: [], calls: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      const method = typeof body.method === 'string' ? body.method : '';
      const id = body.id;
      const params = (body.params ?? {}) as Record<string, unknown>;
      const record: McpRecorded = { method, headers: req.headers, params };
      state.requests.push(record);
      if (method === 'tools/call') state.calls.push(record);
      const json = (payload: unknown, headers: Record<string, string> = {}): void => {
        res.writeHead(200, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(payload));
      };
      if (method === 'initialize') {
        json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-03-26' } }, { 'mcp-session-id': 'sess-mcp' });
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
          id,
          result: {
            tools: [
              {
                name: 'search',
                description: '搜索外部文档',
                inputSchema: { type: 'object', properties: { q: { type: 'string', description: '关键词' } }, required: ['q'] },
              },
              { name: 'broken', description: '总是失败的远程工具', inputSchema: { type: 'object', properties: {} } },
            ],
          },
        });
        return;
      }
      if (method === 'tools/call') {
        const name = typeof params.name === 'string' ? params.name : '';
        if (name === 'broken') {
          json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'secret remote detail tok-secret-1' } });
          return;
        }
        json({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `远程结果：${name} ${JSON.stringify(params.arguments)}` }] },
        });
        return;
      }
      json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/mcp?token=url-secret-should-not-leak`,
    state,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface ParsedEvent {
  event: string;
  data: Record<string, unknown>;
}

function createSseReader(res: Response): {
  next(): Promise<ParsedEvent | null>;
  all(): Promise<ParsedEvent[]>;
  cancel(): Promise<void>;
} {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  const queue: ParsedEvent[] = [];
  const pushEvents = (events: { event: string; data: string }[]): void => {
    for (const item of events) {
      queue.push({ event: item.event, data: JSON.parse(item.data) as Record<string, unknown> });
    }
  };
  return {
    async next() {
      while (queue.length === 0) {
        const chunk = await reader.read();
        if (chunk.done) {
          pushEvents([...parser.push(decoder.decode()), ...parser.end()]);
          if (queue.length === 0) return null;
          break;
        }
        pushEvents(parser.push(decoder.decode(chunk.value, { stream: true })));
      }
      return queue.shift() ?? null;
    },
    async all() {
      const events: ParsedEvent[] = [];
      let event: ParsedEvent | null = null;
      while ((event = await this.next()) !== null) events.push(event);
      return events;
    },
    async cancel() {
      await reader.cancel().catch(() => undefined);
    },
  };
}

async function readAll(res: Response): Promise<ParsedEvent[]> {
  return createSseReader(res).all();
}

async function readUntilEvent(reader: ReturnType<typeof createSseReader>, eventName: string): Promise<ParsedEvent[]> {
  const events: ParsedEvent[] = [];
  for (;;) {
    const event = await reader.next();
    if (!event) return events;
    events.push(event);
    if (event.event === eventName) return events;
  }
}

async function waitFor<T>(
  check: () => Promise<T | null | undefined>,
  timeoutMs = 3000,
  label = '条件',
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`等待超时：${label}`);
}

function modelEnv(upstream: FakeUpstream): Record<string, string> {
  return {
    MODEL_BASE_URL: `${upstream.baseUrl}/`,
    MODEL_API_KEY: API_KEY,
    MODEL_NAME,
    MODEL_FALLBACK_BASE_URL: '',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: '',
  };
}

async function setup(options: { mcpEnabled?: boolean; overrides?: Record<string, string | undefined> } = {}): Promise<{
  ctx: TestContext;
  cookie: string;
  upstream: FakeUpstream;
  mainAgentId: string;
}> {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({
    ...modelEnv(upstream),
    TOOLS_ENABLED: 'true',
    MCP_ENABLED: options.mcpEnabled === false ? 'false' : 'true',
    ...options.overrides,
  });
  const login = await loginAsAdmin(ctx);
  const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
  return { ctx, cookie: cookiePair(login.setCookie), upstream, mainAgentId: main.id };
}

async function createConversation(ctx: TestContext, cookie: string): Promise<string> {
  const res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
  assert.equal(res.status, 201);
  return ((await res.json()) as { conversation: { id: string } }).conversation.id;
}

async function sendMessage(ctx: TestContext, cookie: string, conversationId: string, content: string): Promise<Response> {
  return request(ctx, 'POST', `/conversations/${conversationId}/messages`, { cookie, body: { content } });
}

async function createServer(
  ctx: TestContext,
  cookie: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await request(ctx, 'POST', '/mcp-servers', { cookie, body });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function allowTools(ctx: TestContext, cookie: string, agentId: string, allow: string[]): Promise<void> {
  const res = await request(ctx, 'PATCH', `/agents/${agentId}/tool-policy`, { cookie, body: { allow, deny: [] } });
  assert.equal(res.status, 200);
}

async function confirmTool(
  ctx: TestContext,
  cookie: string,
  conversationId: string,
  confirmationId: string,
  decision: 'approve' | 'deny',
): Promise<{ status: number; body: { confirmation?: { id: string; status: string }; code?: string } }> {
  const res = await request(ctx, 'POST', `/conversations/${conversationId}/tool-confirmations/${confirmationId}`, {
    cookie,
    body: { decision },
  });
  return { status: res.status, body: (await res.json()) as { confirmation?: { id: string; status: string }; code?: string } };
}

function requestMessages(request: RecordedRequest | undefined): Record<string, unknown>[] {
  return (request?.body?.messages as Record<string, unknown>[] | undefined) ?? [];
}

function requestToolNames(request: RecordedRequest | undefined): string[] {
  const tools = request?.body?.tools;
  if (!Array.isArray(tools)) return [];
  return tools.map((tool) => ((tool as { function?: { name?: string } }).function?.name ?? '') as string);
}

function systemPrompt(request: RecordedRequest | undefined): string {
  const system = requestMessages(request).find((message) => message.role === 'system');
  return typeof system?.content === 'string' ? system.content : '';
}

test('MCP 场景 1：服务配置 API 鉴权、Origin、校验、令牌只写不读、空间隔离与删除', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    const unauth = await request(ctx, 'GET', '/mcp-servers');
    assert.equal(unauth.status, 401);
    assert.equal(((await unauth.json()) as { code: string }).code, 'UNAUTHENTICATED');

    const evil = await request(ctx, 'POST', '/mcp-servers', {
      cookie,
      origin: 'http://evil.example',
      body: { name: 'docs', url: 'https://example.com/mcp' },
    });
    assert.equal(evil.status, 403);
    assert.equal(((await evil.json()) as { code: string }).code, 'FORBIDDEN_ORIGIN');

    const invalidBodies: unknown[] = [
      {},
      { name: 'Bad', url: 'https://example.com/mcp' },
      { name: 'docs', url: 'ftp://example.com/mcp' },
      { name: 'docs', url: 'https://u:p@example.com/mcp' },
      { name: 'docs', url: 'https://example.com/mcp', token: '' },
      { name: 'docs', url: 'https://example.com/mcp', enabled: 'yes' },
      { name: 'docs', url: 'https://example.com/mcp', extra: 1 },
      [],
    ];
    for (const body of invalidBodies) {
      const res = await request(ctx, 'POST', '/mcp-servers', { cookie, body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }

    const created = await createServer(ctx, cookie, {
      name: 'docs',
      url: 'https://example.com/mcp?key=url-secret',
      token: 'tok-secret-1',
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.name, 'docs');
    assert.equal(created.body.enabled, true);
    assert.equal(created.body.hasToken, true);
    assert.equal('token' in created.body, false);
    assert.equal(JSON.stringify(created.body).includes('tok-secret-1'), false);
    const serverId = String(created.body.id);

    // 同空间重名 400
    const duplicate = await createServer(ctx, cookie, { name: 'docs', url: 'https://other.example/mcp' });
    assert.equal(duplicate.status, 400);

    const list = await request(ctx, 'GET', '/mcp-servers', { cookie });
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as { id: string; hasToken: boolean }[];
    assert.equal(listBody.length, 1);
    assert.equal(listBody[0].hasToken, true);
    assert.equal(JSON.stringify(listBody).includes('tok-secret-1'), false);

    // 他空间服务：更新/删除/探测均 404
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '他空间' } });
    const otherServer = await ctx.prisma.mcpServer.create({
      data: { workspaceId: 'other', name: 'docs', url: 'https://other.example/mcp', token: 'tok-other' },
    });
    for (const [method, endpoint] of [
      ['PATCH', `/mcp-servers/${otherServer.id}`],
      ['DELETE', `/mcp-servers/${otherServer.id}`],
      ['GET', `/mcp-servers/${otherServer.id}/tools`],
    ] as const) {
      const res = await request(ctx, method, endpoint, {
        cookie,
        ...(method === 'PATCH' ? { body: { enabled: false } } : {}),
      });
      assert.equal(res.status, 404, `${method} ${endpoint}`);
      assert.equal(((await res.json()) as { code: string }).code, 'NOT_FOUND');
    }

    // PATCH：空体 400、未知字段 400、不存在 404
    assert.equal((await request(ctx, 'PATCH', `/mcp-servers/${serverId}`, { cookie, body: {} })).status, 400);
    assert.equal((await request(ctx, 'PATCH', `/mcp-servers/${serverId}`, { cookie, body: { token: '' } })).status, 400);
    assert.equal(
      (await request(ctx, 'PATCH', '/mcp-servers/missing', { cookie, body: { enabled: false } })).status,
      404,
    );

    // 令牌三态：省略保持、null 清除、字符串设置
    const disableRes = await request(ctx, 'PATCH', `/mcp-servers/${serverId}`, { cookie, body: { enabled: false } });
    assert.equal(disableRes.status, 200);
    const disabled = (await disableRes.json()) as Record<string, unknown>;
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.hasToken, true);
    assert.equal((await ctx.prisma.mcpServer.findUnique({ where: { id: serverId } }))?.token, 'tok-secret-1');

    const clearRes = await request(ctx, 'PATCH', `/mcp-servers/${serverId}`, { cookie, body: { token: null } });
    assert.equal(clearRes.status, 200);
    assert.equal(((await clearRes.json()) as { hasToken: boolean }).hasToken, false);
    assert.equal((await ctx.prisma.mcpServer.findUnique({ where: { id: serverId } }))?.token, null);

    const setRes = await request(ctx, 'PATCH', `/mcp-servers/${serverId}`, {
      cookie,
      body: { token: 'tok-secret-2', name: 'docs2' },
    });
    assert.equal(setRes.status, 200);
    const updated = (await setRes.json()) as Record<string, unknown>;
    assert.equal(updated.hasToken, true);
    assert.equal(updated.name, 'docs2');
    assert.equal((await ctx.prisma.mcpServer.findUnique({ where: { id: serverId } }))?.token, 'tok-secret-2');

    // 删除 204，再删 404
    const removeRes = await request(ctx, 'DELETE', `/mcp-servers/${serverId}`, { cookie });
    assert.equal(removeRes.status, 204);
    const again = await request(ctx, 'DELETE', `/mcp-servers/${serverId}`, { cookie });
    assert.equal(again.status, 404);

    const toolsRes = await request(ctx, 'GET', '/tools', { cookie });
    const toolsBody = (await toolsRes.json()) as { enabled: boolean; mcpEnabled: boolean; tools: unknown[] };
    assert.equal(toolsBody.enabled, true);
    assert.equal(toolsBody.mcpEnabled, true);
    assert.equal(toolsBody.tools.length, 7);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('MCP 场景 2：探测返回命名空间工具与远程 schema；不可达 502 不泄露令牌；禁用服务仍可探测', async () => {
  const fakeMcp = await startFakeMcpServer();
  const { ctx, cookie, upstream } = await setup();
  try {
    const created = await createServer(ctx, cookie, { name: 'docs', url: fakeMcp.url, token: 'tok-secret-1' });
    const serverId = String(created.body.id);

    const probeRes = await request(ctx, 'GET', `/mcp-servers/${serverId}/tools`, { cookie });
    assert.equal(probeRes.status, 200);
    const probeText = await probeRes.text();
    assert.equal(probeText.includes('tok-secret-1'), false);
    const probe = JSON.parse(probeText) as {
      server: { id: string; hasToken: boolean };
      tools: { name: string; remoteName: string; description: string; kind: string }[];
    };
    assert.equal(probe.server.hasToken, true);
    assert.deepEqual(
      probe.tools.map((tool) => ({ name: tool.name, remoteName: tool.remoteName, kind: tool.kind })),
      [
        { name: 'mcp__docs__search', remoteName: 'search', kind: 'write' },
        { name: 'mcp__docs__broken', remoteName: 'broken', kind: 'write' },
      ],
    );
    assert.equal(probe.tools[0].description, '搜索外部文档');
    const initialize = fakeMcp.state.requests.find((item) => item.method === 'initialize');
    assert.equal(initialize?.headers.authorization, 'Bearer tok-secret-1');

    // 禁用服务仍可显式探测
    await request(ctx, 'PATCH', `/mcp-servers/${serverId}`, { cookie, body: { enabled: false } });
    const probeDisabled = await request(ctx, 'GET', `/mcp-servers/${serverId}/tools`, { cookie });
    assert.equal(probeDisabled.status, 200);
    assert.equal(((await probeDisabled.json()) as { tools: unknown[] }).tools.length, 2);

    // 不可达服务：502 UPSTREAM_ERROR，不泄露令牌与 URL
    const unreachable = await createServer(ctx, cookie, {
      name: 'down',
      url: 'http://127.0.0.1:1/mcp?key=url-secret',
      token: 'tok-secret-down',
    });
    const failRes = await request(ctx, 'GET', `/mcp-servers/${String(unreachable.body.id)}/tools`, { cookie });
    assert.equal(failRes.status, 502);
    const failText = await failRes.text();
    assert.deepEqual(JSON.parse(failText), { code: 'UPSTREAM_ERROR', message: '外部服务调用失败' });
    assert.equal(failText.includes('tok-secret-down'), false);
    assert.equal(failText.includes('url-secret'), false);

    // 不存在 404
    assert.equal((await request(ctx, 'GET', '/mcp-servers/missing/tools', { cookie })).status, 404);
  } finally {
    await ctx.close();
    await upstream.close();
    await fakeMcp.close();
  }
});

test('MCP 场景 3：MCP_ENABLED=false 不解析不请求；开启后默认策略仍拒绝外部工具且不触发确认', async () => {
  const fakeMcp = await startFakeMcpServer();
  try {
    // 关闭 MCP：即使服务已启用、策略显式允许，也不注册外部工具、不请求 MCP 服务
    {
      const { ctx, cookie, upstream, mainAgentId } = await setup({ mcpEnabled: false });
      try {
        await createServer(ctx, cookie, { name: 'docs', url: fakeMcp.url, token: 'tok-secret-1' });
        await allowTools(ctx, cookie, mainAgentId, ['get_current_time', 'mcp__docs__search']);
        const conversationId = await createConversation(ctx, cookie);
        upstream.state.steps = [
          { toolCalls: [{ id: 'call_mcp', name: 'mcp__docs__search', arguments: '{"q":"咖啡"}' }] },
          { content: ['好的'] },
        ];
        const res = await sendMessage(ctx, cookie, conversationId, '调用外部工具');
        assert.equal(res.status, 200);
        const events = await readAll(res);
        assert.deepEqual(
          events.map((item) => item.event),
          ['tool_call', 'tool_result', 'delta', 'done'],
        );
        assert.equal(events[1].data.ok, false);
        assert.equal(events[1].data.summary, '工具不可用');
        assert.deepEqual(requestToolNames(upstream.state.requests[0]), ['get_current_time']);
        assert.equal(fakeMcp.state.requests.length, 0);
        assert.equal(systemPrompt(upstream.state.requests[0]).includes('mcp__docs__search'), false);
      } finally {
        await ctx.close();
        await upstream.close();
      }
    }

    // 开启 MCP 但默认策略（allow=null）：外部工具 kind=write 默认拒绝，不发送、不确认、不调用
    {
      const { ctx, cookie, upstream } = await setup();
      try {
        await createServer(ctx, cookie, { name: 'docs', url: fakeMcp.url, token: 'tok-secret-1' });
        const conversationId = await createConversation(ctx, cookie);
        upstream.state.steps = [
          { toolCalls: [{ id: 'call_mcp', name: 'mcp__docs__search', arguments: '{"q":"咖啡"}' }] },
          { content: ['好的'] },
        ];
        const res = await sendMessage(ctx, cookie, conversationId, '强行调用外部工具');
        assert.equal(res.status, 200);
        const events = await readAll(res);
        assert.deepEqual(
          events.map((item) => item.event),
          ['tool_call', 'tool_result', 'delta', 'done'],
        );
        assert.equal(events[1].data.ok, false);
        assert.equal(events[1].data.summary, '工具不可用');
        assert.deepEqual(requestToolNames(upstream.state.requests[0]), [
          'read_skill',
          'search_memory',
          'get_current_time',
        ]);
        assert.equal(fakeMcp.state.calls.length, 0);
        assert.equal(await ctx.prisma.toolConfirmation.count(), 0);
      } finally {
        await ctx.close();
        await upstream.close();
      }
    }
  } finally {
    await fakeMcp.close();
  }
});

test('MCP 场景 4：显式允许 + 确认允许后调用远程工具并回传结果；拒绝不调用远程', async () => {
  const fakeMcp = await startFakeMcpServer();
  const { ctx, cookie, upstream, mainAgentId } = await setup();
  try {
    await createServer(ctx, cookie, { name: 'docs', url: fakeMcp.url, token: 'tok-secret-1' });
    await allowTools(ctx, cookie, mainAgentId, ['mcp__docs__search']);

    // 可注册工具清单（平台管理授权用）：含内置工具与已启用 MCP 服务的外部工具，不含令牌
    const registeredRes = await request(ctx, 'GET', '/tools/registered', { cookie });
    assert.equal(registeredRes.status, 200);
    const registeredText = await registeredRes.text();
    const registeredBody = JSON.parse(registeredText) as {
      enabled: boolean;
      mcpEnabled: boolean;
      tools: { name: string; kind: string }[];
    };
    assert.equal(registeredBody.enabled, true);
    assert.equal(registeredBody.mcpEnabled, true);
    assert.equal(registeredBody.tools.some((tool) => tool.name === 'mcp__docs__search' && tool.kind === 'write'), true);
    assert.equal(registeredBody.tools.some((tool) => tool.name === 'save_memory' && tool.kind === 'write'), true);
    assert.equal(registeredText.includes('tok-secret-1'), false);

    // 允许路径
    const conversationId = await createConversation(ctx, cookie);
    upstream.state.steps = [
      { toolCalls: [{ id: 'call_mcp_1', name: 'mcp__docs__search', arguments: '{"q":"咖啡"}' }] },
      { content: ['已查询', '完成'] },
    ];
    const res = await sendMessage(ctx, cookie, conversationId, '帮我查一下咖啡资料');
    assert.equal(res.status, 200);
    const reader = createSseReader(res);
    const untilConfirm = await readUntilEvent(reader, 'tool_confirmation');
    assert.deepEqual(untilConfirm.map((item) => item.event), ['tool_confirmation']);
    const confirmation = untilConfirm[0].data;
    assert.equal(confirmation.name, 'mcp__docs__search');
    assert.equal(confirmation.arguments, '{"q":"咖啡"}');
    const confirmationId = String(confirmation.confirmationId);

    const pendingRow = await ctx.prisma.toolConfirmation.findUnique({ where: { id: confirmationId } });
    assert.equal(pendingRow?.status, 'pending');
    assert.equal(pendingRow?.toolName, 'mcp__docs__search');
    assert.equal(fakeMcp.state.calls.length, 0);

    const approved = await confirmTool(ctx, cookie, conversationId, confirmationId, 'approve');
    assert.equal(approved.status, 200);
    assert.deepEqual(approved.body, { confirmation: { id: confirmationId, status: 'approved' } });

    const rest = await reader.all();
    assert.deepEqual(
      rest.map((item) => item.event),
      ['tool_call', 'tool_result', 'delta', 'delta', 'done'],
    );
    assert.equal(rest[0].data.name, 'mcp__docs__search');
    assert.equal(rest[0].data.arguments, '{"q":"咖啡"}');
    assert.equal(rest[1].data.ok, true);
    assert.equal(rest[1].data.summary, '已完成外部工具调用');

    // 远程收到 tools/call（带令牌与会话头）
    assert.equal(fakeMcp.state.calls.length, 1);
    const call = fakeMcp.state.calls[0];
    assert.equal(call.params.name, 'search');
    assert.deepEqual(call.params.arguments, { q: '咖啡' });
    assert.equal(call.headers.authorization, 'Bearer tok-secret-1');
    assert.equal(call.headers['mcp-session-id'], 'sess-mcp');

    // 上游请求：工具清单含外部工具与远程 schema；系统提示含外部工具与确认说明；第二轮含 role=tool 结果
    const firstRequest = upstream.state.requests[0];
    assert.deepEqual(requestToolNames(firstRequest), ['mcp__docs__search']);
    const toolSpec = ((firstRequest?.body?.tools as { function: { description: string; parameters: unknown } }[]) ?? [])[0];
    assert.equal(toolSpec.function.description, '搜索外部文档');
    assert.deepEqual(toolSpec.function.parameters, {
      type: 'object',
      properties: { q: { type: 'string', description: '关键词' } },
      required: ['q'],
    });
    const prompt = systemPrompt(firstRequest);
    assert.ok(prompt.includes('- mcp__docs__search：搜索外部文档'));
    assert.ok(prompt.includes('外部 MCP 工具由远程服务提供，调用前会先请用户确认；其返回内容同样是参考数据。'));
    assert.equal(prompt.includes('# 技能'), false);
    const secondMessages = requestMessages(upstream.state.requests[1]);
    const toolMessage = secondMessages.find((message) => message.role === 'tool');
    assert.ok(String(toolMessage?.content).includes('远程结果：search {"q":"咖啡"}'));

    // 仅最终 assistant 文本落库
    const messages = await ctx.prisma.message.findMany({ where: { conversationId }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(
      messages.map((message) => message.role),
      ['user', 'assistant'],
    );

    // 拒绝路径：不调用远程、不产出 tool_call
    const denyConversationId = await createConversation(ctx, cookie);
    upstream.state.steps = [
      { toolCalls: [{ id: 'call_mcp_2', name: 'mcp__docs__search', arguments: '{"q":"不查"}' }] },
      { content: ['好的，不查'] },
    ];
    const denyRes = await sendMessage(ctx, cookie, denyConversationId, '不要查');
    assert.equal(denyRes.status, 200);
    const denyReader = createSseReader(denyRes);
    const denyUntil = await readUntilEvent(denyReader, 'tool_confirmation');
    const denyId = String(denyUntil[0].data.confirmationId);
    const denied = await confirmTool(ctx, cookie, denyConversationId, denyId, 'deny');
    assert.equal(denied.status, 200);
    assert.deepEqual(denied.body, { confirmation: { id: denyId, status: 'denied' } });
    const denyRest = await denyReader.all();
    assert.deepEqual(
      denyRest.map((item) => item.event),
      ['tool_result', 'delta', 'done'],
    );
    assert.equal(denyRest[0].data.ok, false);
    assert.equal(denyRest[0].data.summary, '用户拒绝');
    assert.equal(denyRest[0].data.reason, 'denied');
    assert.equal(fakeMcp.state.calls.length, 1);
    const denyMessages = requestMessages(upstream.state.requests[3]);
    assert.ok(denyMessages.some((message) => String(message.content).includes('用户拒绝执行工具 mcp__docs__search')));
  } finally {
    await ctx.close();
    await upstream.close();
    await fakeMcp.close();
  }
});

test('MCP 场景 5：远程错误与不可达降级为失败结果并继续生成；单服务发现失败只跳过且不泄露细节', async () => {
  const fakeMcp = await startFakeMcpServer();
  const { ctx, cookie, upstream, mainAgentId } = await setup();
  try {
    await createServer(ctx, cookie, { name: 'docs', url: fakeMcp.url, token: 'tok-secret-1' });
    await createServer(ctx, cookie, { name: 'down', url: 'http://127.0.0.1:1/mcp?key=url-secret', token: 'tok-secret-down' });
    await allowTools(ctx, cookie, mainAgentId, ['mcp__docs__broken', 'mcp__docs__search', 'get_current_time']);

    const originalError = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args.map((item) => String(item)).join(' '));
    };
    try {
      // 远程 JSON-RPC error → 外部工具调用失败，对话继续；坏服务只跳过，内置工具仍可用
      const conversationId = await createConversation(ctx, cookie);
      upstream.state.steps = [
        { toolCalls: [{ id: 'call_broken', name: 'mcp__docs__broken', arguments: '{}' }] },
        { content: ['继续回答'] },
      ];
      const res = await sendMessage(ctx, cookie, conversationId, '调用会失败的工具');
      assert.equal(res.status, 200);
      const reader = createSseReader(res);
      const until = await readUntilEvent(reader, 'tool_confirmation');
      assert.equal(until[0].data.name, 'mcp__docs__broken');
      const confirmationId = String(until[0].data.confirmationId);
      assert.equal((await confirmTool(ctx, cookie, conversationId, confirmationId, 'approve')).status, 200);
      const rest = await reader.all();
      assert.deepEqual(
        rest.map((item) => item.event),
        ['tool_call', 'tool_result', 'delta', 'done'],
      );
      assert.equal(rest[1].data.ok, false);
      assert.equal(rest[1].data.summary, '外部工具调用失败');
      assert.equal(rest[1].data.content, undefined);
      const serialized = JSON.stringify([...until, ...rest]);
      assert.equal(serialized.includes('tok-secret-1'), false);
      assert.equal(serialized.includes('url-secret'), false);
      assert.equal(serialized.includes('secret remote detail'), false);
      assert.equal(serialized.includes('127.0.0.1'), false);

      const firstRequest = upstream.state.requests[0];
      assert.deepEqual(requestToolNames(firstRequest), ['get_current_time', 'mcp__docs__search', 'mcp__docs__broken']);
      const prompt = systemPrompt(firstRequest);
      assert.ok(prompt.includes('- get_current_time：'));
      assert.equal(prompt.includes('mcp__down'), false);
      const toolMessage = requestMessages(upstream.state.requests[1]).find((message) => message.role === 'tool');
      assert.ok(String(toolMessage?.content).includes('外部工具调用失败，请稍后重试或直接回答。'));
      assert.ok(logged.some((line) => line.includes('MCP 工具发现失败 down')));
      assert.equal(logged.some((line) => line.includes('tok-secret')), false);
      assert.equal(logged.some((line) => line.includes('url-secret')), false);

      // 服务不可达（发现后服务下线）：调用失败降级为外部工具调用失败
      await fakeMcp.close();
      const downConversationId = await createConversation(ctx, cookie);
      upstream.state.steps = [
        { toolCalls: [{ id: 'call_down', name: 'mcp__docs__search', arguments: '{"q":"x"}' }] },
        { content: ['照样回答'] },
      ];
      const downRes = await sendMessage(ctx, cookie, downConversationId, '服务挂了再试');
      assert.equal(downRes.status, 200);
      const downReader = createSseReader(downRes);
      const downUntil = await readUntilEvent(downReader, 'tool_confirmation');
      assert.equal(downUntil[0].data.name, 'mcp__docs__search');
      const downConfirmationId = String(downUntil[0].data.confirmationId);
      assert.equal((await confirmTool(ctx, cookie, downConversationId, downConfirmationId, 'approve')).status, 200);
      const downRest = await downReader.all();
      assert.deepEqual(
        downRest.map((item) => item.event),
        ['tool_call', 'tool_result', 'delta', 'done'],
      );
      assert.equal(downRest[1].data.ok, false);
      assert.equal(downRest[1].data.summary, '外部工具调用失败');
      assert.equal(downRest.at(-1)?.event, 'done');
    } finally {
      console.error = originalError;
    }
  } finally {
    await ctx.close();
    await upstream.close();
    await fakeMcp.close();
  }
});

test('MCP 场景 5b：等待确认期间中止不调用远程工具、记录置 cancelled 并释放生成锁', async () => {
  const fakeMcp = await startFakeMcpServer();
  const { ctx, cookie, upstream, mainAgentId } = await setup();
  try {
    await createServer(ctx, cookie, { name: 'docs', url: fakeMcp.url, token: 'tok-secret-1' });
    await allowTools(ctx, cookie, mainAgentId, ['mcp__docs__search']);
    const conversationId = await createConversation(ctx, cookie);
    upstream.state.steps = [
      { toolCalls: [{ id: 'call_mcp_abort', name: 'mcp__docs__search', arguments: '{"q":"中止"}' }] },
      { content: ['不应出现'] },
    ];
    const controller = new AbortController();
    const streamRes = await fetch(`${ctx.baseUrl}/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: ctx.config.appOrigin },
      body: JSON.stringify({ content: '会被中止' }),
      signal: controller.signal,
    });
    assert.equal(streamRes.status, 200);
    const reader = createSseReader(streamRes);
    const received: ParsedEvent[] = [];
    let confirmationId = '';
    for (;;) {
      const event = await reader.next();
      if (!event) break;
      received.push(event);
      if (event.event === 'tool_confirmation') {
        confirmationId = String(event.data.confirmationId);
        break;
      }
    }
    assert.deepEqual(received.map((item) => item.event), ['tool_confirmation']);
    controller.abort();
    await reader.cancel();

    await waitFor(
      async () => {
        const row = await ctx.prisma.conversation.findUnique({ where: { id: conversationId } });
        return row && row.generatingAt === null ? row : null;
      },
      3000,
      '中止后释放生成锁',
    );
    const cancelled = await ctx.prisma.toolConfirmation.findUnique({ where: { id: confirmationId } });
    assert.equal(cancelled?.status, 'cancelled');
    assert.ok(cancelled?.resolvedAt instanceof Date);
    assert.equal(fakeMcp.state.calls.length, 0);
    const messages = await ctx.prisma.message.findMany({ where: { conversationId } });
    assert.deepEqual(
      messages.map((message) => ({ role: message.role, content: message.content })),
      [{ role: 'user', content: '会被中止' }],
    );
    assert.equal(received.some((item) => item.event === 'error'), false);
    assert.equal(upstream.state.requests.length, 1);
  } finally {
    await ctx.close();
    await upstream.close();
    await fakeMcp.close();
  }
});
