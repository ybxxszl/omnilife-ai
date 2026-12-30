import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';

import { ChatAbortedError, UpstreamError } from '../../src/chat/upstream';
import { loadConfig } from '../../src/config';
import { AiGateway } from '../../src/gateway/ai-gateway';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test',
  APP_ORIGIN: 'http://localhost:3000',
} as NodeJS.ProcessEnv;

const MESSAGES = [{ role: 'user' as const, content: '你好' }];

function gatewayFor(primary: string, fallback?: string): AiGateway {
  const env: NodeJS.ProcessEnv = {
    ...BASE_ENV,
    MODEL_BASE_URL: primary,
    MODEL_API_KEY: 'sk-primary-secret',
    MODEL_NAME: 'primary-model',
  };
  if (fallback) {
    env.MODEL_FALLBACK_BASE_URL = fallback;
    env.MODEL_FALLBACK_API_KEY = 'sk-fallback-secret';
    env.MODEL_FALLBACK_NAME = 'fallback-model';
  }
  return new AiGateway(loadConfig(env));
}

type Route = (req: http.IncomingMessage, res: http.ServerResponse, body: Record<string, unknown> | null) => void;

interface RecordedRequest {
  path: string;
  body: Record<string, unknown> | null;
}

interface FakeUpstream {
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

/** 按路径前缀分发的本地替身上游：/primary 与 /fallback 各自可配置行为。 */
async function startUpstream(routes: Record<string, Route>): Promise<FakeUpstream> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      const path = req.url ?? '';
      let body: Record<string, unknown> | null = null;
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      } catch {
        body = null;
      }
      requests.push({ path, body });
      const key = Object.keys(routes).find((prefix) => path.startsWith(prefix));
      if (!key) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      routes[key](req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const sseOk = (texts: string[]): Route => (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  for (const text of texts) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  }
  res.end('data: [DONE]\n\n');
};

const jsonOk = (content: string): Route => (_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
};

const httpError = (status: number): Route => (_req, res) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end('{"error":"upstream leaked body sk-primary-secret"}');
};

const hang = (): Route => () => {
  /* 保持连接不响应，等待客户端超时或中止 */
};

async function collect(gen: AsyncGenerator<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const value of gen) out.push(value);
  return out;
}

function isModelNotConfigured(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const response = error.getResponse() as { code?: string };
  return response.code === 'MODEL_NOT_CONFIGURED';
}

test('streamChat：主模型成功逐段产出且不调用备用模型', async () => {
  const upstream = await startUpstream({
    '/primary': sseOk(['你', '好']),
    '/fallback': sseOk(['不应出现']),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const deltas = await collect(gateway.streamChat({ messages: MESSAGES }));
    assert.deepEqual(deltas, ['你', '好']);
    assert.deepEqual(upstream.requests.map((item) => item.path), ['/primary/chat/completions']);
    assert.equal(upstream.requests[0].body?.model, 'primary-model');
    assert.equal(upstream.requests[0].body?.stream, true);
  } finally {
    await upstream.close();
  }
});

test('streamChat：主模型首段前失败（HTTP 500）回退备用一次并产出', async () => {
  const upstream = await startUpstream({
    '/primary': httpError(500),
    '/fallback': sseOk(['备用', '回复']),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const deltas = await collect(gateway.streamChat({ messages: MESSAGES }));
    assert.deepEqual(deltas, ['备用', '回复']);
    assert.deepEqual(upstream.requests.map((item) => item.path), [
      '/primary/chat/completions',
      '/fallback/chat/completions',
    ]);
    assert.equal(upstream.requests[0].body?.model, 'primary-model');
    assert.equal(upstream.requests[1].body?.model, 'fallback-model');
  } finally {
    await upstream.close();
  }
});

test('streamChat：主模型连接失败回退备用一次并产出', async () => {
  const upstream = await startUpstream({ '/fallback': sseOk(['备用']) });
  try {
    // 127.0.0.1:1 无监听，连接立即失败
    const gateway = gatewayFor('http://127.0.0.1:1', `${upstream.baseUrl}/fallback`);
    const deltas = await collect(gateway.streamChat({ messages: MESSAGES }));
    assert.deepEqual(deltas, ['备用']);
    assert.deepEqual(upstream.requests.map((item) => item.path), ['/fallback/chat/completions']);
  } finally {
    await upstream.close();
  }
});

test('streamChat：主模型已产出增量后失败不回退，按 UpstreamError 抛出', async () => {
  const upstream = await startUpstream({
    '/primary': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '开头' } }] })}\n\n`);
      setTimeout(() => res.destroy(), 20);
    },
    '/fallback': sseOk(['不应出现']),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const received: string[] = [];
    await assert.rejects(
      (async () => {
        for await (const delta of gateway.streamChat({ messages: MESSAGES })) received.push(delta);
      })(),
      (error: unknown) => error instanceof UpstreamError,
    );
    assert.deepEqual(received, ['开头']);
    assert.deepEqual(upstream.requests.map((item) => item.path), ['/primary/chat/completions']);
  } finally {
    await upstream.close();
  }
});

test('streamChat：客户端中止抛 ChatAbortedError 且不回退', async () => {
  const upstream = await startUpstream({
    '/primary': (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '第一段' } }] })}\n\n`);
      // 保持连接不结束，等待客户端中止
    },
    '/fallback': sseOk(['不应出现']),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const controller = new AbortController();
    const gen = gateway.streamChat({ messages: MESSAGES, signal: controller.signal });
    assert.equal((await gen.next()).value, '第一段');
    const pending = gen.next();
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await assert.rejects(pending, ChatAbortedError);
    assert.deepEqual(upstream.requests.map((item) => item.path), ['/primary/chat/completions']);
  } finally {
    await upstream.close();
  }
});

test('streamChat：两套模型都失败抛最后的脱敏 UpstreamError，不含 Key 与上游响应体', async () => {
  const upstream = await startUpstream({
    '/primary': httpError(500),
    '/fallback': httpError(503),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    await assert.rejects(
      collect(gateway.streamChat({ messages: MESSAGES })),
      (error: unknown) => {
        assert.ok(error instanceof UpstreamError);
        assert.equal(error.message, '模型服务返回错误（HTTP 503）');
        assert.equal(error.message.includes('sk-primary-secret'), false);
        assert.equal(error.message.includes('leaked'), false);
        return true;
      },
    );
    assert.deepEqual(upstream.requests.map((item) => item.path), [
      '/primary/chat/completions',
      '/fallback/chat/completions',
    ]);
  } finally {
    await upstream.close();
  }
});

test('未配置模型：streamChat 与 complete 均抛 MODEL_NOT_CONFIGURED', async () => {
  const gateway = new AiGateway(loadConfig({ ...BASE_ENV }));
  assert.equal(gateway.isConfigured(), false);
  await assert.rejects(collect(gateway.streamChat({ messages: MESSAGES })), isModelNotConfigured);
  await assert.rejects(gateway.complete({ messages: MESSAGES }), isModelNotConfigured);
});

test('complete：主模型成功返回内容且不调用备用模型，请求 stream:false', async () => {
  const upstream = await startUpstream({
    '/primary': jsonOk('  主模型结果  '),
    '/fallback': jsonOk('不应出现'),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    assert.equal(gateway.isConfigured(), true);
    const content = await gateway.complete({ messages: MESSAGES, maxTokens: 128, temperature: 0.3 });
    assert.equal(content, '主模型结果');
    assert.deepEqual(upstream.requests.map((item) => item.path), ['/primary/chat/completions']);
    const body = upstream.requests[0].body;
    assert.equal(body?.model, 'primary-model');
    assert.equal(body?.stream, false);
    assert.equal(body?.max_tokens, 128);
    assert.equal(body?.temperature, 0.3);
  } finally {
    await upstream.close();
  }
});

test('complete：主模型失败回退备用一次并返回备用结果', async () => {
  const upstream = await startUpstream({
    '/primary': httpError(500),
    '/fallback': jsonOk('备用结果'),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const content = await gateway.complete({ messages: MESSAGES });
    assert.equal(content, '备用结果');
    assert.deepEqual(upstream.requests.map((item) => item.path), [
      '/primary/chat/completions',
      '/fallback/chat/completions',
    ]);
    assert.equal(upstream.requests[1].body?.model, 'fallback-model');
    assert.equal(upstream.requests[1].body?.stream, false);
  } finally {
    await upstream.close();
  }
});

test('complete：客户端中止抛 ChatAbortedError 且不回退', async () => {
  const upstream = await startUpstream({
    '/primary': hang(),
    '/fallback': jsonOk('不应出现'),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const controller = new AbortController();
    const pending = gateway.complete({ messages: MESSAGES, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 30));
    controller.abort();
    await assert.rejects(pending, ChatAbortedError);
    assert.deepEqual(upstream.requests.map((item) => item.path), ['/primary/chat/completions']);
  } finally {
    await upstream.close();
  }
});

test('complete：两套都失败抛最后 UpstreamError；超时映射为响应超时且无备用时不重试', async () => {
  const upstream = await startUpstream({
    '/primary': httpError(500),
    '/fallback': httpError(502),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    await assert.rejects(
      gateway.complete({ messages: MESSAGES }),
      (error: unknown) => error instanceof UpstreamError && error.message === '模型服务返回错误（HTTP 502）',
    );
    assert.equal(upstream.requests.length, 2);
  } finally {
    await upstream.close();
  }

  const hanging = await startUpstream({ '/primary': hang() });
  try {
    const gateway = gatewayFor(`${hanging.baseUrl}/primary`);
    await assert.rejects(
      gateway.complete({ messages: MESSAGES, timeoutMs: 30 }),
      (error: unknown) => error instanceof UpstreamError && error.message === '模型服务响应超时',
    );
    assert.equal(hanging.requests.length, 1);
  } finally {
    await hanging.close();
  }
});
