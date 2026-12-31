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
const MODEL_NAME = 'fake-model';

/** 由环境变量注入模型服务配置（D-031）：指向本地替身上游；备用模型显式置空，避免本机 .env 干扰（D-053）。 */
function modelEnv(upstream: FakeUpstream, apiKey: string = API_KEY): Record<string, string> {
  return {
    MODEL_BASE_URL: `${upstream.baseUrl}/`,
    MODEL_API_KEY: apiKey,
    MODEL_NAME,
    MODEL_FALLBACK_BASE_URL: '',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: '',
  };
}

/** 显式空串覆盖本机 .env 的 MODEL_*（踩坑台账 #7），用于「未配置模型」场景。 */
const EMPTY_MODEL_ENV: Record<string, string> = {
  MODEL_BASE_URL: '',
  MODEL_API_KEY: '',
  MODEL_NAME: '',
  MODEL_FALLBACK_BASE_URL: '',
  MODEL_FALLBACK_API_KEY: '',
  MODEL_FALLBACK_NAME: '',
};

async function setup(options: { model?: boolean; overrides?: Record<string, string | undefined> } = {}): Promise<{
  ctx: TestContext;
  cookie: string;
  upstream: FakeUpstream;
}> {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const envOverrides: Record<string, string | undefined> = {
    ...(options.model === false ? EMPTY_MODEL_ENV : modelEnv(upstream)),
    ...options.overrides,
  };
  const ctx = await startTestApp(envOverrides);
  const login = await loginAsAdmin(ctx);
  return { ctx, cookie: cookiePair(login.setCookie), upstream };
}

test('场景 1 + 5：未配置模型（MODEL_* 全空）——status false、旧模型配置路由移除、发送 400 不落库不调上游', async () => {
  const { ctx, cookie, upstream } = await setup({ model: false });
  try {
    // status 需登录，未登录 401
    let res = await request(ctx, 'GET', '/chat/status');
    assert.equal(res.status, 401);
    assert.equal(((await res.json()) as { code: string }).code, 'UNAUTHENTICATED');

    res = await request(ctx, 'GET', '/chat/status', { cookie });
    assert.equal(res.status, 200);
    const statusText = await res.text();
    assert.deepEqual(JSON.parse(statusText), { modelConfigured: false });
    assert.equal(statusText.includes(API_KEY), false);

    // 旧模型配置接口已移除
    const removedRoutes: [string, string, unknown?][] = [
      ['GET', '/model-config'],
      ['PUT', '/model-config', { baseUrl: 'https://api.example.com', apiKey: API_KEY, model: 'm' }],
      ['DELETE', '/model-config'],
      ['POST', '/model-config/test'],
    ];
    for (const [method, endpoint, body] of removedRoutes) {
      res = await request(ctx, method, endpoint, { cookie, body });
      assert.equal(res.status, 404, `${method} ${endpoint} 应不存在`);
    }

    res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    assert.equal(res.status, 201);
    const conversation = ((await res.json()) as { conversation: { id: string } }).conversation;

    // 未配置发送消息 → 400 MODEL_NOT_CONFIGURED，不落库、不调用上游
    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body: { content: '你好' } });
    assert.equal(res.status, 400);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    const errorBody = (await res.json()) as { code: string; message: string };
    assert.equal(errorBody.code, 'MODEL_NOT_CONFIGURED');
    assert.equal(JSON.stringify(errorBody).includes(API_KEY), false);
    assert.equal(await ctx.prisma.message.count(), 0);
    assert.equal(upstream.state.requests.length, 0);

    // 校验顺序：消息内容校验先于模型配置
    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body: { content: '   ' } });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');

    // 校验顺序：模型配置先于会话归属（不存在的会话在未配置时仍是 MODEL_NOT_CONFIGURED）
    res = await request(ctx, 'POST', '/conversations/not-exist/messages', { cookie, body: { content: '你好' } });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'MODEL_NOT_CONFIGURED');
    assert.equal(await ctx.prisma.message.count(), 0);

    // 未登录 401、跨站 403（均不落库）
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

test('场景 4 + 5：已配置模型——status true（需登录）、旧接口移除、流式回复成功、消息落库顺序、标题自动生成、上游请求形状与全量上下文', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    let res = await request(ctx, 'GET', '/chat/status');
    assert.equal(res.status, 401);
    res = await request(ctx, 'GET', '/chat/status', { cookie });
    assert.equal(res.status, 200);
    const statusText = await res.text();
    assert.deepEqual(JSON.parse(statusText), { modelConfigured: true });
    assert.equal(statusText.includes(API_KEY), false);
    assert.equal(statusText.includes(upstream.baseUrl), false);
    assert.equal(statusText.includes(MODEL_NAME), false);

    res = await request(ctx, 'PUT', '/model-config', {
      cookie,
      body: { baseUrl: 'https://api.example.com', apiKey: API_KEY, model: 'm' },
    });
    assert.equal(res.status, 404);

    res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const conversation = ((await res.json()) as { conversation: { id: string; title: string } }).conversation;
    assert.equal(conversation.title, '新会话');

    const content = '  帮我写一段问候语  ';
    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body: { content } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
    assert.equal(res.headers.get('cache-control'), 'no-cache, no-transform');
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

    // 上游请求形状：Bearer 明文 Key（仅内存）、model、stream:true、系统上下文 + 历史消息
    const firstRequest = upstream.state.requests.at(-1);
    assert.ok(firstRequest);
    assert.equal(firstRequest.url, '/v1/chat/completions');
    assert.equal(firstRequest.method, 'POST');
    assert.equal(firstRequest.headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(firstRequest.body?.model, 'fake-model');
    assert.equal(firstRequest.body?.stream, true);
    const firstMessages = firstRequest.body?.messages ?? [];
    assert.equal(firstMessages[0]?.role, 'system');
    assert.ok(firstMessages[0]?.content.includes('# 平台规则'));
    assert.ok(firstMessages[0]?.content.includes('# 当前助手：豆沙包 🥟'));
    assert.ok(firstMessages[0]?.content.includes('# 用户画像'));
    assert.ok(firstMessages[0]?.content.includes('一不小心睡着了'));
    assert.ok(firstMessages[0]?.content.includes('# 助手规则'));
    assert.deepEqual(firstMessages.slice(1), [{ role: 'user', content: '帮我写一段问候语' }]);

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
    const secondMessages = secondRequest?.body?.messages ?? [];
    assert.equal(secondMessages[0]?.role, 'system');
    assert.equal(secondMessages[0]?.content, firstMessages[0]?.content);
    assert.deepEqual(secondMessages.slice(1), [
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

test('场景 7：前置条件与输入校验（已配置模型）——非法内容 400 不落库、不存在 404、未登录 401、跨站 403', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    let res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const conversation = ((await res.json()) as { conversation: { id: string } }).conversation;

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
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 6：上游失败/非法流/空回复/中途断流/客户端中止——error 事件、已生成部分保留、锁释放', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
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

test('场景 7b（跨实例）：两个 API 实例共享数据库时同一会话仍互斥，锁结束后释放', async () => {
  const { ctx, cookie, upstream } = await setup();
  const ctx2 = await startTestApp(modelEnv(upstream), { initializeAdmin: false });
  try {
    upstream.state.mode = 'slow';
    upstream.state.deltaTexts = ['一', '二', '三'];
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const convId = ((await created.json()) as { conversation: { id: string } }).conversation.id;

    const resA = await request(ctx, 'POST', `/conversations/${convId}/messages`, { cookie, body: { content: '实例 A' } });
    assert.equal(resA.status, 200);
    const readerA = createSseReader(resA);
    assert.equal((await readerA.next())?.event, 'delta');

    // 另一实例进程内存为空，但共享数据库中的生成锁仍生效 → 409，且冲突请求不落库
    const conflict = await request(ctx2, 'POST', `/conversations/${convId}/messages`, {
      cookie,
      body: { content: '实例 B' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(((await conflict.json()) as { code: string }).code, 'GENERATION_IN_PROGRESS');
    const messagesDuring = await ctx.prisma.message.findMany({ where: { conversationId: convId } });
    assert.deepEqual(messagesDuring.map((message) => message.content), ['实例 A']);

    const rest = await readerA.all();
    assert.equal(rest.at(-1)?.event, 'done');
    const row = await ctx.prisma.conversation.findUnique({ where: { id: convId } });
    assert.equal(row?.generatingAt, null);

    // 锁释放后另一实例可继续发送
    upstream.state.mode = 'ok';
    upstream.state.deltaTexts = ['好'];
    const after = await request(ctx2, 'POST', `/conversations/${convId}/messages`, {
      cookie,
      body: { content: '实例 B 继续' },
    });
    assert.equal(after.status, 200);
    const eventsAfter = await readAll(after);
    assert.equal(eventsAfter.at(-1)?.event, 'done');
  } finally {
    await ctx2.close();
    await ctx.close();
    await upstream.close();
  }
});

test('场景 7c（过期锁回收）：generatingAt 超过阈值视为过期，可重新获取并正常生成', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    upstream.state.mode = 'ok';
    upstream.state.deltaTexts = ['恢复'];
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const convId = ((await created.json()) as { conversation: { id: string } }).conversation.id;
    // 模拟持有进程异常退出：锁停在超过 120 秒之前
    await ctx.prisma.conversation.update({
      where: { id: convId },
      data: { generatingAt: new Date(Date.now() - 130_000) },
    });

    const res = await request(ctx, 'POST', `/conversations/${convId}/messages`, { cookie, body: { content: '锁过期' } });
    assert.equal(res.status, 200);
    const events = await readAll(res);
    assert.equal(events.at(-1)?.event, 'done');
    const row = await ctx.prisma.conversation.findUnique({ where: { id: convId } });
    assert.equal(row?.generatingAt, null);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 7d（生成期间会话被并发删除）：流以 error NOT_FOUND 收尾，不误报内部错误', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    upstream.state.mode = 'slow';
    upstream.state.deltaTexts = ['一', '二', '三', '四'];
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const convId = ((await created.json()) as { conversation: { id: string } }).conversation.id;
    const res = await request(ctx, 'POST', `/conversations/${convId}/messages`, { cookie, body: { content: '会被删掉' } });
    assert.equal(res.status, 200);
    const reader = createSseReader(res);
    assert.equal((await reader.next())?.event, 'delta');

    const del = await request(ctx, 'DELETE', `/conversations/${convId}`, { cookie });
    assert.equal(del.status, 204);

    const rest = await reader.all();
    const last = rest.at(-1);
    assert.equal(last?.event, 'error');
    assert.equal((last?.data as { code: string }).code, 'NOT_FOUND');
    assert.equal(await ctx.prisma.message.count({ where: { conversationId: convId } }), 0);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 5（自动标题条件更新）：首条消息前已重命名则保留自定义标题，后续消息也不改写', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const convId = ((await created.json()) as { conversation: { id: string; title: string } }).conversation.id;

    const renamed = await request(ctx, 'PATCH', `/conversations/${convId}`, { cookie, body: { title: '我的自定义标题' } });
    assert.equal(renamed.status, 200);
    assert.equal(((await renamed.json()) as { conversation: { title: string } }).conversation.title, '我的自定义标题');

    // 首条用户消息：userCount 为 1，但标题已不是默认值，条件更新不得覆盖
    let res = await request(ctx, 'POST', `/conversations/${convId}/messages`, { cookie, body: { content: '自动标题不该生效' } });
    assert.equal(res.status, 200);
    const firstEvents = await readAll(res);
    assert.equal(firstEvents.at(-1)?.event, 'done');
    const firstDone = firstEvents.at(-1)?.data as { conversation: { title: string } };
    assert.equal(firstDone.conversation.title, '我的自定义标题');

    const detail = await request(ctx, 'GET', `/conversations/${convId}`, { cookie });
    const detailBody = (await detail.json()) as { conversation: { title: string }; messages: { content: string }[] };
    assert.equal(detailBody.conversation.title, '我的自定义标题');
    assert.equal(detailBody.messages[0]?.content, '自动标题不该生效');

    // 第二条消息：标题保持自定义值，updatedAt 仍推进
    upstream.state.deltaTexts = ['后续'];
    res = await request(ctx, 'POST', `/conversations/${convId}/messages`, { cookie, body: { content: '继续' } });
    assert.equal(res.status, 200);
    const secondEvents = await readAll(res);
    assert.equal(secondEvents.at(-1)?.event, 'done');
    assert.equal((secondEvents.at(-1)?.data as { conversation: { title: string } }).conversation.title, '我的自定义标题');
    const after = await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: convId } });
    assert.equal(after.title, '我的自定义标题');
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 6 + 9：数据归属与越权——他空间会话/消息不可见不可改（404）、两表 workspaceId 必填、ModelConfig 表已删除', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: { title: '本空间会话' } });
    const own = ((await created.json()) as { conversation: { id: string } }).conversation;

    // ModelConfig 表已在迁移中删除；Conversation/Message 保留
    const modelConfigTable = await ctx.prisma.$queryRaw<{ reg: string | null }[]>`
      SELECT to_regclass('public."ModelConfig"')::text AS reg
    `;
    assert.equal(modelConfigTable[0]?.reg, null);

    // 直接改库构造另一空间及其数据
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherAgent = await ctx.prisma.agent.create({
      data: {
        workspaceId: 'other',
        slug: 'main',
        name: '别人的助手',
        emoji: '🤖',
        theme: '另一个空间的默认助手',
        isDefault: true,
        sortOrder: 0,
      },
    });
    const otherConversation = await ctx.prisma.conversation.create({
      data: { workspaceId: 'other', agentId: otherAgent.id, title: '别人的秘密会话' },
    });
    await ctx.prisma.message.create({
      data: { conversationId: otherConversation.id, workspaceId: 'other', role: 'user', content: '别人的秘密消息' },
    });

    // 列表不出现他空间会话
    let res = await request(ctx, 'GET', '/conversations', { cookie });
    const list = ((await res.json()) as { conversations: { id: string; title: string }[] }).conversations;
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

    // 域二两张表的 workspaceId 均 NOT NULL（D-017）
    const columns = await ctx.prisma.$queryRaw<{ table_name: string; is_nullable: string }[]>`
      SELECT table_name, is_nullable
      FROM information_schema.columns
      WHERE column_name = 'workspaceId' AND table_name IN ('Conversation', 'Message')
      ORDER BY table_name
    `;
    assert.deepEqual(
      columns.map((column) => ({ table: column.table_name, nullable: column.is_nullable })),
      [
        { table: 'Conversation', nullable: 'NO' },
        { table: 'Message', nullable: 'NO' },
      ],
    );
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 5 + 7：会话导出（单会话 Markdown 含工具回放、全部会话 JSON、空会话、404 与空间隔离、401）', async () => {
  const { ctx, cookie, upstream } = await setup();
  try {
    // 未登录 401
    let res = await request(ctx, 'GET', '/conversations/export');
    assert.equal(res.status, 401);
    res = await request(ctx, 'GET', '/conversations/not-exist/export');
    assert.equal(res.status, 401);

    // 本空间：一个有消息（含工具调用记录）的会话 + 一个空会话
    res = await request(ctx, 'POST', '/conversations', { cookie, body: { title: '导出测试会话' } });
    assert.equal(res.status, 201);
    const exported = ((await res.json()) as { conversation: { id: string } }).conversation;
    res = await request(ctx, 'POST', `/conversations/${exported.id}/messages`, { cookie, body: { content: '你好' } });
    assert.equal(res.status, 200);
    await readAll(res);
    res = await request(ctx, 'POST', '/conversations', { cookie, body: { title: '空会话' } });
    assert.equal(res.status, 201);
    const empty = ((await res.json()) as { conversation: { id: string } }).conversation;

    const dbMessages = await ctx.prisma.message.findMany({
      where: { conversationId: exported.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    assert.equal(dbMessages.length, 2);
    const userMessage = dbMessages.find((message) => message.role === 'user');
    const assistantMessage = dbMessages.find((message) => message.role === 'assistant');
    assert.ok(userMessage && assistantMessage);
    await ctx.prisma.toolCallRecord.createMany({
      data: [
        {
          workspaceId: 'personal',
          conversationId: exported.id,
          messageId: assistantMessage.id,
          toolCallId: 'call_search',
          toolName: 'search_memory',
          kind: 'read',
          arguments: '{"query":"咖啡"}',
          status: 'done',
          summary: '找到 1 条记忆',
          createdAt: new Date(assistantMessage.createdAt.getTime() + 1),
        },
        {
          workspaceId: 'personal',
          conversationId: exported.id,
          messageId: assistantMessage.id,
          toolCallId: 'call_save',
          toolName: 'save_memory',
          kind: 'write',
          arguments: '{"content":"不应写入"}',
          status: 'denied',
          summary: '用户拒绝',
          createdAt: new Date(assistantMessage.createdAt.getTime() + 2),
        },
      ],
    });

    // 他空间数据
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherAgent = await ctx.prisma.agent.create({
      data: {
        workspaceId: 'other',
        slug: 'main',
        name: '别人的助手',
        emoji: '🤖',
        theme: '别处',
        isDefault: true,
        sortOrder: 0,
      },
    });
    const otherConversation = await ctx.prisma.conversation.create({
      data: { workspaceId: 'other', agentId: otherAgent.id, title: '别人的秘密会话' },
    });
    await ctx.prisma.message.create({
      data: { conversationId: otherConversation.id, workspaceId: 'other', role: 'user', content: '别人的秘密消息' },
    });

    // 单会话导出
    res = await request(ctx, 'GET', `/conversations/${exported.id}/export`, { cookie });
    assert.equal(res.status, 200);
    const singleText = await res.text();
    const single = JSON.parse(singleText) as {
      conversation: { id: string; title: string };
      exportedAt: string;
      filename: string;
      markdown: string;
    };
    assert.equal(single.conversation.id, exported.id);
    assert.equal(single.conversation.title, '导出测试会话');
    assert.ok(!Number.isNaN(Date.parse(single.exportedAt)));
    assert.equal(single.filename, `导出测试会话-${exported.id.slice(0, 8)}.md`);
    assert.ok(single.markdown.startsWith('# 导出测试会话\n'));
    assert.ok(single.markdown.includes('- 助手：'));
    assert.ok(single.markdown.includes('- 消息数：2'));
    assert.ok(single.markdown.includes('## 用户 · '));
    assert.ok(single.markdown.includes('## 助手 · '));
    assert.ok(single.markdown.includes('你好'));
    assert.ok(single.markdown.includes('你好，世界'));
    assert.ok(single.markdown.includes('### 工具调用'));
    assert.ok(single.markdown.includes('- [已完成] search_memory（只读）：找到 1 条记忆'));
    assert.ok(single.markdown.includes('- [已拒绝] save_memory（写入）：用户拒绝'));
    assert.ok(single.markdown.includes('参数：{"query":"咖啡"}'));
    assert.equal(single.markdown.includes('允许'), false);
    assert.equal(single.markdown.includes('拒绝执行'), false);
    assert.equal(singleText.includes(API_KEY), false);
    assert.equal(singleText.includes(MODEL_NAME), false);
    assert.equal(singleText.includes('别人的秘密'), false);
    assert.equal(singleText.includes('平台规则'), false);

    // 空会话导出仍为合法 Markdown
    res = await request(ctx, 'GET', `/conversations/${empty.id}/export`, { cookie });
    assert.equal(res.status, 200);
    const emptyExport = (await res.json()) as { filename: string; markdown: string };
    assert.equal(emptyExport.filename, `空会话-${empty.id.slice(0, 8)}.md`);
    assert.ok(emptyExport.markdown.includes('# 空会话'));
    assert.ok(emptyExport.markdown.includes('- 消息数：0'));
    assert.ok(emptyExport.markdown.includes('（暂无消息）'));

    // 不存在 / 他空间 404 且不泄露内容
    res = await request(ctx, 'GET', '/conversations/not-exist/export', { cookie });
    assert.equal(res.status, 404);
    res = await request(ctx, 'GET', `/conversations/${otherConversation.id}/export`, { cookie });
    assert.equal(res.status, 404);
    const notFoundText = await res.text();
    assert.equal(notFoundText.includes('别人的秘密'), false);
    assert.equal((JSON.parse(notFoundText) as { code: string }).code, 'NOT_FOUND');

    // 全部会话导出：仅当前空间、文件列表与内容含工具回放
    res = await request(ctx, 'GET', '/conversations/export', { cookie });
    assert.equal(res.status, 200);
    const allText = await res.text();
    const all = JSON.parse(allText) as {
      generatedAt: string;
      summary: { conversations: number; messages: number };
      files: { path: string; content: string; bytes: number }[];
    };
    assert.ok(!Number.isNaN(Date.parse(all.generatedAt)));
    assert.deepEqual(all.summary, { conversations: 2, messages: 2 });
    assert.equal(all.files.length, 2);
    const exportedFile = all.files.find((file) => file.path.startsWith('conversations/导出测试会话-'));
    assert.ok(exportedFile);
    assert.equal(exportedFile.path, `conversations/导出测试会话-${exported.id.slice(0, 8)}.md`);
    assert.equal(exportedFile.content, single.markdown);
    assert.equal(exportedFile.bytes, Buffer.byteLength(exportedFile.content, 'utf8'));
    assert.ok(exportedFile.content.includes('- [已完成] search_memory（只读）：找到 1 条记忆'));
    const emptyFile = all.files.find((file) => file.path.startsWith('conversations/空会话-'));
    assert.ok(emptyFile);
    assert.ok(emptyFile.content.includes('（暂无消息）'));
    assert.equal(allText.includes('别人的秘密'), false);
    assert.equal(allText.includes(API_KEY), false);
    assert.equal(allText.includes(MODEL_NAME), false);

    // 导出不改库
    assert.equal(await ctx.prisma.message.count({ where: { conversationId: exported.id } }), 2);
    assert.equal(await ctx.prisma.conversation.count({ where: { workspaceId: 'personal' } }), 2);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});
