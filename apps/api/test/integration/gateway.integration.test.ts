import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { SseParser } from '@omnilife/shared';

import { AiGateway } from '../../src/gateway/ai-gateway';
import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp, TestContext } from './helpers';

type UpstreamMode = 'ok' | 'json-ok' | 'http-500';

interface RecordedRequest {
  url: string;
  method: string;
  headers: http.IncomingHttpHeaders;
  body: { model?: string; messages?: unknown[]; stream?: boolean } | null;
}

interface FakeUpstream {
  baseUrl: string;
  state: { mode: UpstreamMode; requests: RecordedRequest[]; deltaTexts: string[]; completeText: string };
  close(): Promise<void>;
}

async function startFakeUpstream(mode: UpstreamMode, deltaTexts: string[], completeText = ''): Promise<FakeUpstream> {
  const state = { mode, requests: [] as RecordedRequest[], deltaTexts, completeText };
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

      if (state.mode === 'http-500') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"error":"upstream leaked body sk-fake-secret"}');
        return;
      }
      if (state.mode === 'json-ok') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: state.completeText } }] }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      for (const text of state.deltaTexts) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    });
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

async function readAllEvents(res: Response): Promise<ParsedEvent[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  const events: ParsedEvent[] = [];
  const push = (items: { event: string; data: string }[]): void => {
    for (const item of items) events.push({ event: item.event, data: JSON.parse(item.data) as Record<string, unknown> });
  };
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) {
      push([...parser.push(decoder.decode()), ...parser.end()]);
      return events;
    }
    push(parser.push(decoder.decode(chunk.value, { stream: true })));
  }
}

const PRIMARY_KEY = 'sk-primary-secret-12345678';
const FALLBACK_KEY = 'sk-fallback-secret-87654321';

function gatewayEnv(primary: FakeUpstream, fallback?: FakeUpstream): Record<string, string> {
  return {
    MODEL_BASE_URL: primary.baseUrl,
    MODEL_API_KEY: PRIMARY_KEY,
    MODEL_NAME: 'primary-model',
    MODEL_FALLBACK_BASE_URL: fallback ? fallback.baseUrl : '',
    MODEL_FALLBACK_API_KEY: fallback ? FALLBACK_KEY : '',
    MODEL_FALLBACK_NAME: fallback ? 'fallback-model' : '',
  };
}

async function setup(
  primaryMode: UpstreamMode,
  fallbackMode?: UpstreamMode,
): Promise<{ ctx: TestContext; cookie: string; primary: FakeUpstream; fallback: FakeUpstream | null }> {
  await resetDatabase();
  const primary = await startFakeUpstream(primaryMode, ['主模型', '回复']);
  const fallback = fallbackMode ? await startFakeUpstream(fallbackMode, ['备用', '回复'], '备用补全结果') : null;
  const ctx = await startTestApp(gatewayEnv(primary, fallback ?? undefined));
  const login = await loginAsAdmin(ctx);
  return { ctx, cookie: cookiePair(login.setCookie), primary, fallback };
}

test('场景 4：主模型返回 500 且配置备用模型——回复来自备用模型并落库，主备请求各一次', async () => {
  const { ctx, cookie, primary, fallback } = await setup('http-500', 'ok');
  try {
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    assert.equal(created.status, 201);
    const conversation = ((await created.json()) as { conversation: { id: string } }).conversation;

    const res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie,
      body: { content: '你好' },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
    const events = await readAllEvents(res);
    const deltas = events.filter((item) => item.event === 'delta');
    assert.deepEqual(deltas.map((item) => item.data.text), ['备用', '回复']);
    assert.equal(events.some((item) => item.event === 'error'), false);
    const done = events.at(-1);
    assert.equal(done?.event, 'done');
    const message = (done?.data as { message: { content: string; role: string } }).message;
    assert.equal(message.role, 'assistant');
    assert.equal(message.content, '备用回复');

    // 落库：user + assistant（来自备用模型）
    const dbMessages = await ctx.prisma.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      dbMessages.map((item) => ({ role: item.role, content: item.content })),
      [
        { role: 'user', content: '你好' },
        { role: 'assistant', content: '备用回复' },
      ],
    );

    // 上游请求：主模型一次、备用模型一次；Key 与模型名各自对应
    assert.equal(primary.state.requests.length, 1);
    assert.equal(primary.state.requests[0].url, '/v1/chat/completions');
    assert.equal(primary.state.requests[0].headers.authorization, `Bearer ${PRIMARY_KEY}`);
    assert.equal(primary.state.requests[0].body?.model, 'primary-model');
    assert.ok(fallback);
    assert.equal(fallback.state.requests.length, 1);
    assert.equal(fallback.state.requests[0].url, '/v1/chat/completions');
    assert.equal(fallback.state.requests[0].headers.authorization, `Bearer ${FALLBACK_KEY}`);
    assert.equal(fallback.state.requests[0].body?.model, 'fallback-model');
    assert.equal(fallback.state.requests[0].body?.stream, true);
  } finally {
    await ctx.close();
    await primary.close();
    if (fallback) await fallback.close();
  }
});

test('场景 4 + 反向：主模型返回 500 且未配置备用模型——仍返回 UPSTREAM_ERROR，不产生 assistant 消息', async () => {
  const { ctx, cookie, primary } = await setup('http-500');
  try {
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const conversation = ((await created.json()) as { conversation: { id: string } }).conversation;
    const res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie,
      body: { content: '你好' },
    });
    assert.equal(res.status, 200);
    const events = await readAllEvents(res);
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'error');
    assert.deepEqual(events[0].data, { code: 'UPSTREAM_ERROR', message: '模型服务返回错误（HTTP 500）' });
    assert.equal(JSON.stringify(events).includes(PRIMARY_KEY), false);
    assert.equal(JSON.stringify(events).includes('leaked'), false);
    const dbMessages = await ctx.prisma.message.findMany({ where: { conversationId: conversation.id } });
    assert.deepEqual(dbMessages.map((item) => item.role), ['user']);
    assert.equal(primary.state.requests.length, 1);
  } finally {
    await ctx.close();
    await primary.close();
  }
});

test('场景 3 + 5：网关非流式补全主模型失败回退备用；网关不暴露任何 HTTP 路由', async () => {
  const { ctx, cookie, primary, fallback } = await setup('http-500', 'json-ok');
  try {
    const gateway = ctx.app.get(AiGateway);
    const content = await gateway.complete({ messages: [{ role: 'user', content: '提炼这段对话' }] });
    assert.equal(content, '备用补全结果');
    assert.ok(fallback);
    assert.equal(primary.state.requests.length, 1);
    assert.equal(fallback.state.requests.length, 1);
    assert.equal(fallback.state.requests[0].body?.model, 'fallback-model');
    assert.equal(fallback.state.requests[0].body?.stream, false);

    // 网关为内部服务：不新增 HTTP 路由
    for (const endpoint of ['/gateway', '/gateway/complete', '/gateway/stream']) {
      const res = await request(ctx, 'POST', endpoint, { cookie, body: { messages: [] } });
      assert.equal(res.status, 404, `POST ${endpoint} 应不存在`);
    }
  } finally {
    await ctx.close();
    await primary.close();
    if (fallback) await fallback.close();
  }
});
