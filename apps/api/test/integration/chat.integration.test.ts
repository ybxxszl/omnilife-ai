import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { decryptApiKey } from '../../src/model-config/api-key-crypto';
import { SseParser } from '../../src/chat/sse-parser';
import {
  cookiePair,
  loginAsAdmin,
  request,
  resetDatabase,
  startTestApp,
  TestContext,
} from './helpers';

type UpstreamMode =
  | 'ok'
  | 'slow'
  | 'http-401'
  | 'non-stream-json'
  | 'invalid-json'
  | 'sse-error'
  | 'empty'
  | 'partial-error'
  | 'stalled';

interface RecordedRequest {
  url: string;
  method: string;
  headers: http.IncomingHttpHeaders;
  body: {
    model?: string;
    messages?: { role: string; content: string }[];
    stream?: boolean;
    max_tokens?: number;
  } | null;
}

interface FakeUpstream {
  baseUrl: string;
  state: { mode: UpstreamMode; requests: RecordedRequest[]; deltaTexts: string[] };
  close(): Promise<void>;
}

async function startFakeUpstream(): Promise<FakeUpstream> {
  const state = {
    mode: 'ok' as UpstreamMode,
    requests: [] as RecordedRequest[],
    deltaTexts: ['你好', '，', '世界'],
  };
  const openSockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body: RecordedRequest['body'] = null;
      try {
        body = raw ? (JSON.parse(raw) as RecordedRequest['body']) : null;
      } catch {
        body = null;
      }
      state.requests.push({ url: req.url ?? '', method: req.method ?? '', headers: req.headers, body });
      const mode = state.mode;

      if (mode === 'http-401') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"error":"invalid api key sk-fake-secret-12345678 leaked-body"}');
        return;
      }
      if (mode === 'non-stream-json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"choices":[]}');
        return;
      }
      if (body?.stream !== true) {
        // 测试连接（非流式最小请求）
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'fake', choices: [{ message: { role: 'assistant', content: 'p' } }] }));
        return;
      }
      if (mode === 'invalid-json') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: {not-json}\n\n');
        return;
      }
      if (mode === 'sse-error') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('event: error\ndata: {"message":"boom"}\n\n');
        return;
      }
      if (mode === 'empty') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: [DONE]\n\n');
        return;
      }

      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      const sendText = (text: string): void => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      };

      if (mode === 'partial-error') {
        sendText('部分内容');
        setTimeout(() => res.destroy(), 20);
        return;
      }
      if (mode === 'stalled') {
        sendText('已生成的开头');
        return; // 保持连接不结束，等待客户端断开
      }
      if (mode === 'slow') {
        let index = 0;
        const tick = (): void => {
          if (res.destroyed) return;
          if (index >= state.deltaTexts.length) {
            res.end('data: [DONE]\n\n');
            return;
          }
          sendText(state.deltaTexts[index]);
          index += 1;
          setTimeout(tick, 60);
        };
        tick();
        return;
      }
      for (const text of state.deltaTexts) sendText(text);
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

const API_KEY = 'sk-fake-secret-12345678';

async function setup(overrides: Record<string, string | undefined> = {}): Promise<{
  ctx: TestContext;
  cookie: string;
  upstream: FakeUpstream;
}> {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp(overrides);
  const login = await loginAsAdmin(ctx);
  return { ctx, cookie: cookiePair(login.setCookie), upstream };
}

async function configureModel(
  ctx: TestContext,
  cookie: string,
  upstream: FakeUpstream,
  apiKey: string = API_KEY,
): Promise<{ baseUrl: string; model: string; apiKeyMasked: string; updatedAt: string }> {
  const res = await request(ctx, 'PUT', '/model-config', {
    cookie,
    body: { baseUrl: `${upstream.baseUrl}/`, apiKey, model: 'fake-model' },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { config: { baseUrl: string; model: string; apiKeyMasked: string; updatedAt: string } };
  return body.config;
}

test('场景 1 + 2 + 3：模型配置保存/掩码/加密入库/保留旧 Key/校验/删除与未登录、跨站拦截', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    // 未登录
    const unauth = await request(ctx, 'GET', '/model-config');
    assert.equal(unauth.status, 401);
    assert.equal(((await unauth.json()) as { code: string }).code, 'UNAUTHENTICATED');

    // 未配置
    let res = await request(ctx, 'GET', '/model-config', { cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { config: null });

    // 首次配置：合法保存，baseUrl 归一化去末尾斜杠，只回显掩码
    res = await request(ctx, 'PUT', '/model-config', {
      cookie,
      body: { baseUrl: '  https://api.example.com/v1///  ', apiKey: `  ${API_KEY}  `, model: '  gpt-test  ' },
    });
    assert.equal(res.status, 200);
    const savedText = await res.text();
    assert.equal(savedText.includes(API_KEY), false, '响应不得回显 API Key 明文');
    const saved = JSON.parse(savedText) as { config: { baseUrl: string; model: string; apiKeyMasked: string; updatedAt: string } };
    assert.equal(saved.config.baseUrl, 'https://api.example.com/v1');
    assert.equal(saved.config.model, 'gpt-test');
    assert.equal(saved.config.apiKeyMasked, '••••5678');
    assert.equal(Number.isNaN(Date.parse(saved.config.updatedAt)), false);

    // DB 中密文非明文、格式 v1、可解回原文
    let record = await ctx.prisma.modelConfig.findUnique({ where: { workspaceId: 'personal' } });
    assert.ok(record);
    assert.equal(record.apiKeyCipher.includes(API_KEY), false);
    assert.equal(record.apiKeyCipher.startsWith('v1:'), true);
    assert.equal(record.apiKeyMasked, '••••5678');
    assert.equal(decryptApiKey(record.apiKeyCipher, ctx.config.modelKeyEncryptionKey), API_KEY);
    const firstCipher = record.apiKeyCipher;

    // PUT 不带 apiKey：保留旧 Key，重新加密得到不同密文
    res = await request(ctx, 'PUT', '/model-config', {
      cookie,
      body: { baseUrl: upstream.baseUrl, model: 'fake-model' },
    });
    assert.equal(res.status, 200);
    const updated = (await res.json()) as { config: { apiKeyMasked: string; baseUrl: string } };
    assert.equal(updated.config.baseUrl, upstream.baseUrl);
    assert.equal(updated.config.apiKeyMasked, '••••5678');
    record = await ctx.prisma.modelConfig.findUnique({ where: { workspaceId: 'personal' } });
    assert.ok(record);
    assert.notEqual(record.apiKeyCipher, firstCipher);
    assert.equal(decryptApiKey(record.apiKeyCipher, ctx.config.modelKeyEncryptionKey), API_KEY);

    // 校验失败：400 VALIDATION_ERROR，且错误体不回显提交值
    const invalidCases: Record<string, unknown>[] = [
      { baseUrl: 'ftp://example.com', apiKey: API_KEY, model: 'm' },
      { baseUrl: 'https://api.example.com/v1?x=1', apiKey: API_KEY, model: 'm' },
      { baseUrl: 'https://user:pass@api.example.com', apiKey: API_KEY, model: 'm' },
      { baseUrl: 'not-a-url', apiKey: API_KEY, model: 'm' },
      { baseUrl: 'https://api.example.com', apiKey: 'sk-bad key secret', model: 'm' },
      { baseUrl: 'https://api.example.com', apiKey: 'sk-bad\nkey-secret', model: 'm' },
      { baseUrl: 'https://api.example.com', apiKey: null, model: 'm' },
      { baseUrl: 'https://api.example.com', apiKey: 12345, model: 'm' },
      { baseUrl: 'https://api.example.com', apiKey: 'k'.repeat(513), model: 'm' },
      { baseUrl: 'https://api.example.com', apiKey: API_KEY, model: '' },
      { baseUrl: 'https://api.example.com', apiKey: API_KEY, model: 'm'.repeat(129) },
      { baseUrl: 'https://api.example.com', apiKey: API_KEY },
      {},
    ];
    for (const body of invalidCases) {
      res = await request(ctx, 'PUT', '/model-config', { cookie, body });
      assert.equal(res.status, 400, `应返回 400：${JSON.stringify(body).slice(0, 80)}`);
      const errorText = await res.text();
      assert.equal((JSON.parse(errorText) as { code: string }).code, 'VALIDATION_ERROR');
      assert.equal(errorText.includes(API_KEY), false);
      assert.equal(errorText.includes('sk-bad key secret'), false);
    }

    // 首次配置缺 apiKey → 400；删除后回到未配置且幂等
    res = await request(ctx, 'DELETE', '/model-config', { cookie });
    assert.equal(res.status, 204);
    res = await request(ctx, 'GET', '/model-config', { cookie });
    assert.deepEqual(await res.json(), { config: null });
    res = await request(ctx, 'PUT', '/model-config', { cookie, body: { baseUrl: 'https://api.example.com', model: 'm' } });
    assert.equal(res.status, 400);
    res = await request(ctx, 'DELETE', '/model-config', { cookie });
    assert.equal(res.status, 204);
    assert.equal(await ctx.prisma.modelConfig.count(), 0);

    // 跨站 Origin 被拒
    res = await request(ctx, 'PUT', '/model-config', {
      cookie,
      origin: 'http://evil.example',
      body: { baseUrl: 'https://api.example.com', apiKey: API_KEY, model: 'm' },
    });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code: string }).code, 'FORBIDDEN_ORIGIN');
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 3：更换 MODEL_KEY_ENCRYPTION_KEY 后旧密文不可解，生成/测试返回 MODEL_CONFIG_UNREADABLE，重新填 Key 可恢复', async () => {
  const { ctx, cookie, upstream } = await setup();
  const otherKey = Buffer.alloc(32, 11).toString('base64');
  try {
    await configureModel(ctx, cookie, upstream);
  } finally {
    await ctx.close();
  }
  const rotated = await startTestApp({ MODEL_KEY_ENCRYPTION_KEY: otherKey });
  try {
    const login = await loginAsAdmin(rotated);
    const rotatedCookie = cookiePair(login.setCookie);

    // 旧密文仍能展示掩码
    let res = await request(rotated, 'GET', '/model-config', { cookie: rotatedCookie });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { config: { apiKeyMasked: string } }).config.apiKeyMasked, '••••5678');

    res = await request(rotated, 'POST', '/model-config/test', { cookie: rotatedCookie });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'MODEL_CONFIG_UNREADABLE');

    res = await request(rotated, 'POST', '/conversations', { cookie: rotatedCookie, body: {} });
    const conversation = ((await res.json()) as { conversation: { id: string } }).conversation;
    res = await request(rotated, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie: rotatedCookie,
      body: { content: '你好' },
    });
    assert.equal(res.status, 400);
    const errorBody = (await res.json()) as { code: string; message: string };
    assert.equal(errorBody.code, 'MODEL_CONFIG_UNREADABLE');
    assert.equal(JSON.stringify(errorBody).includes(API_KEY), false);
    assert.equal(await rotated.prisma.message.count(), 0);

    // 重新提交 apiKey 后恢复
    res = await request(rotated, 'PUT', '/model-config', {
      cookie: rotatedCookie,
      body: { baseUrl: upstream.baseUrl, apiKey: 'sk-new-secret-87654321', model: 'fake-model' },
    });
    assert.equal(res.status, 200);
    res = await request(rotated, 'POST', '/model-config/test', { cookie: rotatedCookie });
    assert.equal(res.status, 200);
    const testBody = (await res.json()) as { ok: boolean; latencyMs: number };
    assert.equal(testBody.ok, true);
  } finally {
    await rotated.close();
    await upstream.close();
  }
});

test('场景 10：测试连接使用已保存配置发非流式最小请求；未配置 400；上游失败返回 ok:false 且不回显 Key', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    let res = await request(ctx, 'POST', '/model-config/test', { cookie });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'MODEL_NOT_CONFIGURED');

    await configureModel(ctx, cookie, upstream);
    res = await request(ctx, 'POST', '/model-config/test', { cookie });
    assert.equal(res.status, 200);
    const okBody = (await res.json()) as { ok: boolean; latencyMs: number };
    assert.equal(okBody.ok, true);
    assert.equal(typeof okBody.latencyMs, 'number');
    const recorded = upstream.state.requests.at(-1);
    assert.ok(recorded);
    assert.equal(recorded.url, '/v1/chat/completions');
    assert.equal(recorded.headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(recorded.body?.stream, false);
    assert.equal(recorded.body?.max_tokens, 1);
    assert.equal(recorded.body?.model, 'fake-model');

    upstream.state.mode = 'http-401';
    res = await request(ctx, 'POST', '/model-config/test', { cookie });
    assert.equal(res.status, 200);
    const failText = await res.text();
    assert.deepEqual(JSON.parse(failText), { ok: false, message: '模型服务返回错误（HTTP 401）' });
    assert.equal(failText.includes(API_KEY), false);
    assert.equal(failText.includes('leaked-body'), false);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 4：会话创建/列表排序/详情/重命名/删除与输入校验、404、未登录、跨站', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    let res = await request(ctx, 'GET', '/conversations');
    assert.equal(res.status, 401);

    // 默认标题
    res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    assert.equal(res.status, 201);
    const first = ((await res.json()) as { conversation: { id: string; title: string; createdAt: string; updatedAt: string } }).conversation;
    assert.equal(first.title, '新会话');
    assert.ok(first.id);

    // 自定义标题去空白
    res = await request(ctx, 'POST', '/conversations', { cookie, body: { title: '  我的会话  ' } });
    assert.equal(res.status, 201);
    const second = ((await res.json()) as { conversation: { id: string; title: string; updatedAt: string } }).conversation;
    assert.equal(second.title, '我的会话');

    // 非法标题
    for (const body of [{ title: '' }, { title: '   ' }, { title: 't'.repeat(101) }, { title: 'a\nb' }, { title: 123 }]) {
      res = await request(ctx, 'POST', '/conversations', { cookie, body });
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }

    // 列表按 updatedAt 降序：second 较新在前
    res = await request(ctx, 'GET', '/conversations', { cookie });
    let list = ((await res.json()) as { conversations: { id: string }[] }).conversations;
    assert.deepEqual(list.map((item) => item.id), [second.id, first.id]);

    // 详情：无消息
    res = await request(ctx, 'GET', `/conversations/${first.id}`, { cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { conversation: first, messages: [] });

    // 给 first 写入消息，供后续验证删除会话时级联删除消息
    const firstOwner = await ctx.prisma.conversation.findUnique({ where: { id: first.id } });
    assert.ok(firstOwner);
    await ctx.prisma.message.createMany({
      data: [
        { conversationId: first.id, workspaceId: firstOwner.workspaceId, role: 'user', content: '将被级联删除的用户消息' },
        { conversationId: first.id, workspaceId: firstOwner.workspaceId, role: 'assistant', content: '将被级联删除的回复' },
      ],
    });
    assert.equal(await ctx.prisma.message.count({ where: { conversationId: first.id } }), 2);

    // 重命名 first → 排到最前
    await new Promise((resolve) => setTimeout(resolve, 5));
    res = await request(ctx, 'PATCH', `/conversations/${first.id}`, { cookie, body: { title: '改过的标题' } });
    assert.equal(res.status, 200);
    const renamed = ((await res.json()) as { conversation: { id: string; title: string } }).conversation;
    assert.equal(renamed.title, '改过的标题');
    res = await request(ctx, 'GET', '/conversations', { cookie });
    list = ((await res.json()) as { conversations: { id: string }[] }).conversations;
    assert.deepEqual(list.map((item) => item.id), [first.id, second.id]);

    // 重命名校验与 404
    res = await request(ctx, 'PATCH', `/conversations/${first.id}`, { cookie, body: { title: '   ' } });
    assert.equal(res.status, 400);
    res = await request(ctx, 'PATCH', '/conversations/not-exist', { cookie, body: { title: 'x' } });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { code: string }).code, 'NOT_FOUND');
    res = await request(ctx, 'GET', '/conversations/not-exist', { cookie });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { code: string }).code, 'NOT_FOUND');

    // 删除：硬删除且级联删除消息
    res = await request(ctx, 'DELETE', `/conversations/${first.id}`, { cookie });
    assert.equal(res.status, 204);
    assert.equal(await ctx.prisma.conversation.count({ where: { id: first.id } }), 0);
    assert.equal(await ctx.prisma.message.count({ where: { conversationId: first.id } }), 0);
    res = await request(ctx, 'GET', `/conversations/${first.id}`, { cookie });
    assert.equal(res.status, 404);
    res = await request(ctx, 'DELETE', `/conversations/${first.id}`, { cookie });
    assert.equal(res.status, 404);

    // 跨站 Origin 被拒
    res = await request(ctx, 'POST', '/conversations', { cookie, origin: 'http://evil.example', body: {} });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code: string }).code, 'FORBIDDEN_ORIGIN');
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 5：流式回复成功——SSE 事件、消息落库顺序、标题自动生成、上游请求形状与全量上下文', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    await configureModel(ctx, cookie, upstream);
    let res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const conversation = ((await res.json()) as { conversation: { id: string; title: string } }).conversation;
    assert.equal(conversation.title, '新会话');

    const content = '  帮我写一段问候语  ';
    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body: { content } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('x-accel-buffering'), 'no');
    const events = await readAll(res);
    const deltas = events.filter((item) => item.event === 'delta');
    const doneEvents = events.filter((item) => item.event === 'done');
    assert.deepEqual(deltas.map((item) => item.data.text), ['你好', '，', '世界']);
    assert.equal(events.some((item) => item.event === 'error'), false);
    assert.equal(doneEvents.length, 1);
    assert.equal(events.at(-1)?.event, 'done');
    const done = doneEvents[0].data as {
      message: { id: string; role: string; content: string; createdAt: string };
      conversation: { id: string; title: string; updatedAt: string };
    };
    assert.equal(done.message.role, 'assistant');
    assert.equal(done.message.content, '你好，世界');
    assert.equal(deltas.map((item) => item.data.text as string).join(''), done.message.content);
    assert.equal(done.conversation.title, '帮我写一段问候语');
    assert.equal(done.conversation.id, conversation.id);

    // 上游请求形状：Bearer 明文 Key（仅内存）、model、stream:true、仅现有历史消息
    const firstRequest = upstream.state.requests.at(-1);
    assert.ok(firstRequest);
    assert.equal(firstRequest.url, '/v1/chat/completions');
    assert.equal(firstRequest.method, 'POST');
    assert.equal(firstRequest.headers.authorization, `Bearer ${API_KEY}`);
    assert.deepEqual(firstRequest.body, {
      model: 'fake-model',
      messages: [{ role: 'user', content: '帮我写一段问候语' }],
      stream: true,
    });

    // 落库：user → assistant 顺序与内容
    res = await request(ctx, 'GET', `/conversations/${conversation.id}`, { cookie });
    const detail = (await res.json()) as {
      conversation: { title: string; updatedAt: string };
      messages: { role: string; content: string }[];
    };
    assert.equal(detail.conversation.title, '帮我写一段问候语');
    assert.deepEqual(
      detail.messages.map((message) => ({ role: message.role, content: message.content })),
      [
        { role: 'user', content: '帮我写一段问候语' },
        { role: 'assistant', content: '你好，世界' },
      ],
    );
    const dbMessages = await ctx.prisma.message.findMany({ where: { conversationId: conversation.id }, orderBy: { createdAt: 'asc' } });
    assert.equal(dbMessages.every((message) => message.workspaceId === 'personal'), true);

    // 第二条消息：携带全量历史（user, assistant, 新 user），标题不再自动改写
    upstream.state.deltaTexts = ['第二段'];
    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie,
      body: { content: '继续' },
    });
    assert.equal(res.status, 200);
    const secondEvents = await readAll(res);
    assert.equal(secondEvents.at(-1)?.event, 'done');
    const secondRequest = upstream.state.requests.at(-1);
    assert.deepEqual(secondRequest?.body?.messages, [
      { role: 'user', content: '帮我写一段问候语' },
      { role: 'assistant', content: '你好，世界' },
      { role: 'user', content: '继续' },
    ]);
    const secondDone = secondEvents.at(-1)?.data as { conversation: { title: string }; message: { content: string } };
    assert.equal(secondDone.conversation.title, '帮我写一段问候语');
    assert.equal(secondDone.message.content, '第二段');
    res = await request(ctx, 'GET', `/conversations/${conversation.id}`, { cookie });
    const detailAfter = (await res.json()) as { messages: { role: string }[] };
    assert.equal(detailAfter.messages.length, 4);

    // 列表已更新排序（updatedAt 不早于 createdAt）
    res = await request(ctx, 'GET', '/conversations', { cookie });
    const list = ((await res.json()) as { conversations: { id: string; updatedAt: string; createdAt: string }[] }).conversations;
    const item = list.find((entry) => entry.id === conversation.id);
    assert.ok(item);
    assert.ok(Date.parse(item.updatedAt) >= Date.parse(item.createdAt));
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 7：前置条件与输入校验——未配置 400、非法内容 400 不落库、未登录 401、404、跨站 403、删除配置后 400', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    let res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const conversation = ((await res.json()) as { conversation: { id: string } }).conversation;

    // 未配置模型 → 400 MODEL_NOT_CONFIGURED，且不落库
    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body: { content: '你好' } });
    assert.equal(res.status, 400);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(((await res.json()) as { code: string }).code, 'MODEL_NOT_CONFIGURED');
    assert.equal(await ctx.prisma.message.count(), 0);
    assert.equal(upstream.state.requests.length, 0);

    await configureModel(ctx, cookie, upstream);

    // 非法内容 → 400 VALIDATION_ERROR，不落库、不调用上游
    for (const body of [{}, { content: '' }, { content: '   ' }, { content: 'm'.repeat(8001) }, { content: 'a\u0000b' }, { content: 123 }]) {
      res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body });
      assert.equal(res.status, 400, `应返回 400：${JSON.stringify(body).slice(0, 40)}`);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }
    assert.equal(await ctx.prisma.message.count(), 0);
    assert.equal(upstream.state.requests.length, 0);

    // 不存在的会话 → 404；未登录 → 401；跨站 → 403
    res = await request(ctx, 'POST', '/conversations/not-exist/messages', { cookie, body: { content: '你好' } });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { code: string }).code, 'NOT_FOUND');

    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { body: { content: '你好' } });
    assert.equal(res.status, 401);

    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie,
      origin: 'http://evil.example',
      body: { content: '你好' },
    });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code: string }).code, 'FORBIDDEN_ORIGIN');
    assert.equal(await ctx.prisma.message.count(), 0);

    // 删除模型配置后发送 → 400 MODEL_NOT_CONFIGURED
    res = await request(ctx, 'DELETE', '/model-config', { cookie });
    assert.equal(res.status, 204);
    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body: { content: '你好' } });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'MODEL_NOT_CONFIGURED');
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 6：上游失败/非法流/空回复/中途断流/客户端中止——error 事件、已生成部分保留、锁释放', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    await configureModel(ctx, cookie, upstream);
    const createConversation = async (): Promise<string> => {
      const res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
      return ((await res.json()) as { conversation: { id: string } }).conversation.id;
    };
    const sendMessage = (id: string, content: string) =>
      request(ctx, 'POST', `/conversations/${id}/messages`, { cookie, body: { content } });

    // 1) 上游 401：error 事件，无 assistant 消息，用户消息落库；message 不含 Key/上游响应体
    upstream.state.mode = 'http-401';
    const conv1 = await createConversation();
    let res = await sendMessage(conv1, '第一问');
    assert.equal(res.status, 200);
    let events = await readAll(res);
    assert.equal(events.some((item) => item.event === 'done'), false);
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'error');
    assert.deepEqual(events[0].data, { code: 'UPSTREAM_ERROR', message: '模型服务返回错误（HTTP 401）' });
    assert.equal(JSON.stringify(events).includes(API_KEY), false);
    assert.equal(JSON.stringify(events).includes('leaked-body'), false);
    let messages = await ctx.prisma.message.findMany({ where: { conversationId: conv1 }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(messages.map((message) => message.role), ['user']);

    // 2) 非流式 JSON / 非法 JSON / 流内 error 事件 / 空回复：均只产生 error 事件且无 assistant 消息
    for (const [mode, expectedMessage] of [
      ['non-stream-json', '模型服务未返回流式响应'],
      ['invalid-json', '模型服务返回的流式数据无法解析'],
      ['sse-error', '模型服务返回错误'],
      ['empty', '模型服务未返回内容'],
    ] as const) {
      upstream.state.mode = mode;
      const conv = await createConversation();
      res = await sendMessage(conv, `问题-${mode}`);
      assert.equal(res.status, 200);
      events = await readAll(res);
      assert.equal(events.length, 1, `${mode} 应只有 1 个 error 事件`);
      assert.equal(events[0].event, 'error');
      assert.equal(events[0].data.code, 'UPSTREAM_ERROR');
      assert.equal(events[0].data.message, expectedMessage);
      messages = await ctx.prisma.message.findMany({ where: { conversationId: conv } });
      assert.deepEqual(messages.map((message) => message.role), ['user']);
    }

    // 3) 已产出部分后断流：delta 已发送，随后 error；已生成部分保存为 assistant 消息
    upstream.state.mode = 'partial-error';
    const conv3 = await createConversation();
    res = await sendMessage(conv3, '讲讲断流');
    events = await readAll(res);
    assert.equal(events[0].event, 'delta');
    assert.equal(events[0].data.text, '部分内容');
    assert.equal(events.at(-1)?.event, 'error');
    assert.equal((events.at(-1)?.data as { code: string }).code, 'UPSTREAM_ERROR');
    assert.equal((events.at(-1)?.data as { message: string }).message, '模型服务连接中断');
    messages = await ctx.prisma.message.findMany({ where: { conversationId: conv3 }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(
      messages.map((message) => ({ role: message.role, content: message.content })),
      [
        { role: 'user', content: '讲讲断流' },
        { role: 'assistant', content: '部分内容' },
      ],
    );

    // 4) 客户端中止：断开后已生成的非空部分保存为 assistant 消息，随后锁释放、可再次发送
    upstream.state.mode = 'stalled';
    const conv4 = await createConversation();
    const controller = new AbortController();
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      cookie,
      origin: ctx.config.appOrigin,
    };
    const streamRes = await fetch(`${ctx.baseUrl}/conversations/${conv4}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ content: '会被中止' }),
      signal: controller.signal,
    });
    assert.equal(streamRes.status, 200);
    const reader = createSseReader(streamRes);
    const firstEvent = await reader.next();
    assert.equal(firstEvent?.event, 'delta');
    assert.equal(firstEvent?.data.text, '已生成的开头');
    controller.abort();
    await reader.cancel();

    const savedPartial = await waitFor(
      () =>
        ctx.prisma.message.findFirst({
          where: { conversationId: conv4, role: 'assistant' },
          orderBy: { createdAt: 'desc' },
        }),
      3000,
      '中止后保存已生成部分',
    );
    assert.equal(savedPartial.content, '已生成的开头');

    // 锁已释放：切回正常模式后可再次发送成功
    upstream.state.mode = 'ok';
    res = await sendMessage(conv4, '再来一次');
    assert.equal(res.status, 200);
    events = await readAll(res);
    assert.equal(events.at(-1)?.event, 'done');
    messages = await ctx.prisma.message.findMany({ where: { conversationId: conv4 }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(messages.map((message) => message.role), ['user', 'assistant', 'user', 'assistant']);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 7（并发）：同一会话进行中再发 → 409 GENERATION_IN_PROGRESS 且不落库；不同会话可并行；结束后可再次发送', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    await configureModel(ctx, cookie, upstream);
    upstream.state.mode = 'slow';
    upstream.state.deltaTexts = ['一', '二', '三'];
    const createConversation = async (): Promise<string> => {
      const res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
      return ((await res.json()) as { conversation: { id: string } }).conversation.id;
    };
    const convA = await createConversation();
    const convB = await createConversation();

    const pendingA = request(ctx, 'POST', `/conversations/${convA}/messages`, { cookie, body: { content: '会话 A' } });
    const resA = await pendingA;
    assert.equal(resA.status, 200);
    const readerA = createSseReader(resA);
    const firstDelta = await readerA.next();
    assert.equal(firstDelta?.event, 'delta');

    // 同一会话并发 → 409
    const conflict = await request(ctx, 'POST', `/conversations/${convA}/messages`, {
      cookie,
      body: { content: '并发请求' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(((await conflict.json()) as { code: string }).code, 'GENERATION_IN_PROGRESS');
    // 冲突请求未落库：convA 此刻只有进行中那次请求的用户消息
    const convAMessages = await ctx.prisma.message.findMany({ where: { conversationId: convA } });
    assert.deepEqual(convAMessages.map((message) => message.content), ['会话 A']);

    // 不同会话并行 → 成功
    const resB = await request(ctx, 'POST', `/conversations/${convB}/messages`, { cookie, body: { content: '会话 B' } });
    assert.equal(resB.status, 200);
    const eventsB = await readAll(resB);
    assert.equal(eventsB.at(-1)?.event, 'done');
    assert.equal((eventsB.at(-1)?.data as { message: { content: string } }).message.content, '一二三');

    // A 完成
    const restA = await readerA.all();
    assert.equal(restA.at(-1)?.event, 'done');
    assert.equal((restA.at(-1)?.data as { message: { content: string } }).message.content, '一二三');
    let messagesA = await ctx.prisma.message.findMany({ where: { conversationId: convA }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(messagesA.map((message) => message.content), ['会话 A', '一二三']);

    // 结束后可再次发送
    upstream.state.mode = 'ok';
    upstream.state.deltaTexts = ['好'];
    const again = await request(ctx, 'POST', `/conversations/${convA}/messages`, { cookie, body: { content: '再来' } });
    assert.equal(again.status, 200);
    const eventsAgain = await readAll(again);
    assert.equal(eventsAgain.at(-1)?.event, 'done');
    messagesA = await ctx.prisma.message.findMany({ where: { conversationId: convA }, orderBy: { createdAt: 'asc' } });
    assert.equal(messagesA.length, 4);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 9：数据归属与越权——他空间会话/消息/模型配置不可见不可改（404），域二表 workspaceId 必填', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    await configureModel(ctx, cookie, upstream);
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: { title: '本空间会话' } });
    const own = ((await created.json()) as { conversation: { id: string } }).conversation;

    // 直接改库构造另一空间及其数据
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherConversation = await ctx.prisma.conversation.create({
      data: { workspaceId: 'other', title: '别人的秘密会话' },
    });
    await ctx.prisma.message.create({
      data: { conversationId: otherConversation.id, workspaceId: 'other', role: 'user', content: '别人的秘密消息' },
    });
    await ctx.prisma.modelConfig.create({
      data: {
        workspaceId: 'other',
        baseUrl: 'https://other.example.com',
        apiKeyCipher: 'v1:other:other:other',
        apiKeyMasked: '••••9999',
        model: 'other-model',
      },
    });

    // 列表不出现他空间会话
    let res = await request(ctx, 'GET', '/conversations', { cookie });
    let list = ((await res.json()) as { conversations: { id: string; title: string }[] }).conversations;
    assert.deepEqual(list.map((item) => item.id), [own.id]);
    assert.equal(JSON.stringify(list).includes('别人的秘密会话'), false);

    // 详情/重命名/删除/发消息 → 全部 404 且不泄露内容
    res = await request(ctx, 'GET', `/conversations/${otherConversation.id}`, { cookie });
    assert.equal(res.status, 404);
    const detailText = await res.text();
    assert.equal(detailText.includes('别人的秘密'), false);
    assert.equal((JSON.parse(detailText) as { code: string }).code, 'NOT_FOUND');

    res = await request(ctx, 'PATCH', `/conversations/${otherConversation.id}`, { cookie, body: { title: '篡改' } });
    assert.equal(res.status, 404);
    res = await request(ctx, 'DELETE', `/conversations/${otherConversation.id}`, { cookie });
    assert.equal(res.status, 404);
    res = await request(ctx, 'POST', `/conversations/${otherConversation.id}/messages`, { cookie, body: { content: '注入' } });
    assert.equal(res.status, 404);

    // 他空间数据未被改动
    const otherAfter = await ctx.prisma.conversation.findUnique({
      where: { id: otherConversation.id },
      include: { messages: true },
    });
    assert.ok(otherAfter);
    assert.equal(otherAfter.title, '别人的秘密会话');
    assert.equal(otherAfter.messages.length, 1);
    assert.equal(otherAfter.messages[0].content, '别人的秘密消息');

    // 模型配置操作只作用于当前空间：删除当前配置不影响他空间
    res = await request(ctx, 'DELETE', '/model-config', { cookie });
    assert.equal(res.status, 204);
    assert.equal(await ctx.prisma.modelConfig.count({ where: { workspaceId: 'personal' } }), 0);
    const otherConfig = await ctx.prisma.modelConfig.findUnique({ where: { workspaceId: 'other' } });
    assert.ok(otherConfig);
    assert.equal(otherConfig.baseUrl, 'https://other.example.com');

    // 重建当前配置后 GET 不会拿到他空间配置
    await configureModel(ctx, cookie, upstream);
    res = await request(ctx, 'GET', '/model-config', { cookie });
    const configView = ((await res.json()) as { config: { baseUrl: string; model: string } }).config;
    assert.equal(configView.model, 'fake-model');
    assert.equal(configView.baseUrl, upstream.baseUrl);

    // 域二三张表的 workspaceId 均 NOT NULL（D-017）
    const columns = await ctx.prisma.$queryRaw<{ table_name: string; is_nullable: string }[]>`
      SELECT table_name, is_nullable
      FROM information_schema.columns
      WHERE column_name = 'workspaceId' AND table_name IN ('ModelConfig', 'Conversation', 'Message')
      ORDER BY table_name
    `;
    assert.deepEqual(
      columns.map((column) => ({ table: column.table_name, nullable: column.is_nullable })),
      [
        { table: 'Conversation', nullable: 'NO' },
        { table: 'Message', nullable: 'NO' },
        { table: 'ModelConfig', nullable: 'NO' },
      ],
    );
  } finally {
    await ctx.close();
    await upstream.close();
  }
});
