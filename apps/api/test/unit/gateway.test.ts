import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';

import { ChatAbortedError, UpstreamError, UpstreamToolSpec } from '../../src/chat/upstream';
import { loadConfig } from '../../src/config';
import { AiGateway, GatewayToolChatEvent, GatewayToolExecutionOutcome } from '../../src/gateway/ai-gateway';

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

async function collectToolEvents(gen: AsyncGenerator<GatewayToolChatEvent>): Promise<GatewayToolChatEvent[]> {
  const out: GatewayToolChatEvent[] = [];
  for await (const value of gen) out.push(value);
  return out;
}

const TOOLS: UpstreamToolSpec[] = [
  {
    type: 'function',
    function: {
      name: 'read_skill',
      description: '读取技能',
      parameters: {
        type: 'object',
        properties: { slug: { type: 'string', description: '技能 slug' } },
        required: ['slug'],
        additionalProperties: false,
      },
    },
  },
];

function toolCallDelta(call: { index: number; id?: string; name: string; arguments: string }): string {
  return `data: ${JSON.stringify({
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: call.index,
              ...(call.id ? { id: call.id } : {}),
              type: 'function',
              function: { name: call.name, arguments: call.arguments },
            },
          ],
        },
      },
    ],
  })}\n\n`;
}

function sseToolCalls(calls: { index: number; id?: string; name: string; arguments: string }[], text?: string): Route {
  return (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    if (text) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    for (const call of calls) res.write(toolCallDelta(call));
    res.end('data: [DONE]\n\n');
  };
}

function sseText(texts: string[]): Route {
  return (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    for (const text of texts) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  };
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

test('streamChatWithTools：模型返回 tool_calls 后执行工具并以 role=tool 回传，第二轮产出文本；事件顺序正确', async () => {
  let requestCount = 0;
  const upstream = await startUpstream({
    '/primary': (req, res, body) => {
      requestCount += 1;
      if (requestCount === 1) {
        sseToolCalls([{ index: 0, id: 'call_1', name: 'read_skill', arguments: '{"slug":"alpha"}' }])(req, res, body);
        return;
      }
      sseText(['最终', '回复'])(req, res, body);
    },
    '/fallback': sseText(['不应出现']),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const executed: { id: string; name: string; arguments: string }[] = [];
    const executeTool = async (call: { id: string; name: string; arguments: string }): Promise<GatewayToolExecutionOutcome> => {
      executed.push(call);
      return { ok: true, summary: '已读取技能', content: '技能正文内容' };
    };
    const events = await collectToolEvents(
      gateway.streamChatWithTools({
        messages: [{ role: 'user', content: '帮我看看 alpha 技能' }],
        tools: TOOLS,
        executeTool,
      }),
    );
    assert.deepEqual(executed, [{ id: 'call_1', name: 'read_skill', arguments: '{"slug":"alpha"}' }]);
    assert.deepEqual(events, [
      { type: 'tool_call', id: 'call_1', name: 'read_skill', arguments: '{"slug":"alpha"}' },
      { type: 'tool_result', id: 'call_1', name: 'read_skill', ok: true, summary: '已读取技能' },
      { type: 'text', text: '最终' },
      { type: 'text', text: '回复' },
    ]);
    assert.deepEqual(upstream.requests.map((item) => item.path), [
      '/primary/chat/completions',
      '/primary/chat/completions',
    ]);
    const firstBody = upstream.requests[0].body as { tools?: unknown; messages?: unknown };
    assert.deepEqual(firstBody.tools, TOOLS);
    assert.deepEqual(firstBody.messages, [{ role: 'user', content: '帮我看看 alpha 技能' }]);
    const secondBody = upstream.requests[1].body as { tools?: unknown; messages?: Record<string, unknown>[] };
    assert.deepEqual(secondBody.tools, TOOLS);
    assert.deepEqual(secondBody.messages, [
      { role: 'user', content: '帮我看看 alpha 技能' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'read_skill', arguments: '{"slug":"alpha"}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '技能正文内容' },
    ]);
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：同一轮多个工具调用按顺序执行，assistant 文本随 tool_calls 一起保留在第二轮消息中', async () => {
  let requestCount = 0;
  const upstream = await startUpstream({
    '/primary': (req, res, body) => {
      requestCount += 1;
      if (requestCount === 1) {
        sseToolCalls(
          [
            { index: 0, id: 'call_a', name: 'read_skill', arguments: '{"slug":"a"}' },
            { index: 1, id: 'call_b', name: 'read_skill', arguments: '{"slug":"b"}' },
          ],
          '先查两个技能',
        )(req, res, body);
        return;
      }
      sseText(['完成'])(req, res, body);
    },
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`);
    const order: string[] = [];
    const executeTool = async (call: { id: string }): Promise<GatewayToolExecutionOutcome> => {
      order.push(call.id);
      return { ok: call.id === 'call_a', summary: call.id === 'call_a' ? '成功' : '失败', content: `结果-${call.id}` };
    };
    const events = await collectToolEvents(
      gateway.streamChatWithTools({
        messages: [{ role: 'user', content: '查两个' }],
        tools: TOOLS,
        executeTool,
      }),
    );
    assert.deepEqual(order, ['call_a', 'call_b']);
    assert.deepEqual(events, [
      { type: 'text', text: '先查两个技能' },
      { type: 'tool_call', id: 'call_a', name: 'read_skill', arguments: '{"slug":"a"}' },
      { type: 'tool_result', id: 'call_a', name: 'read_skill', ok: true, summary: '成功' },
      { type: 'tool_call', id: 'call_b', name: 'read_skill', arguments: '{"slug":"b"}' },
      { type: 'tool_result', id: 'call_b', name: 'read_skill', ok: false, summary: '失败' },
      { type: 'text', text: '完成' },
    ]);
    const secondMessages = (upstream.requests[1].body as { messages: Record<string, unknown>[] }).messages;
    assert.equal(secondMessages[1].role, 'assistant');
    assert.equal(secondMessages[1].content, '先查两个技能');
    assert.equal((secondMessages[1].tool_calls as unknown[]).length, 2);
    assert.deepEqual(secondMessages.slice(2), [
      { role: 'tool', tool_call_id: 'call_a', content: '结果-call_a' },
      { role: 'tool', tool_call_id: 'call_b', content: '结果-call_b' },
    ]);
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：轮次超过上限抛 UpstreamError（已产出文本已返回），不执行超限轮次的工具', async () => {
  const upstream = await startUpstream({
    '/primary': sseToolCalls([{ index: 0, id: 'call_1', name: 'read_skill', arguments: '{"slug":"a"}' }], '思考中'),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`);
    let executions = 0;
    const received: GatewayToolChatEvent[] = [];
    await assert.rejects(
      (async () => {
        for await (const event of gateway.streamChatWithTools({
          messages: [{ role: 'user', content: '循环' }],
          tools: TOOLS,
          maxRounds: 2,
          executeTool: async () => {
            executions += 1;
            return { ok: true, summary: 'ok', content: '结果' };
          },
        })) {
          received.push(event);
        }
      })(),
      (error: unknown) => error instanceof UpstreamError && error.message === '工具调用轮次超过上限',
    );
    assert.equal(executions, 1);
    assert.equal(upstream.requests.length, 2);
    assert.deepEqual(
      received.map((event) => event.type),
      ['text', 'tool_call', 'tool_result', 'text'],
    );
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：主备回退仅在首轮尚无输出与工具执行前生效', async () => {
  // 主模型首轮失败 → 回退备用并完整跑完工具循环
  const fallbackCalls: Record<string, unknown>[] = [];
  const upstream = await startUpstream({
    '/primary': httpError(500),
    '/fallback': (req, res, body) => {
      fallbackCalls.push(body ?? {});
      if (fallbackCalls.length === 1) {
        sseToolCalls([{ index: 0, id: 'call_f', name: 'read_skill', arguments: '{"slug":"a"}' }])(req, res, body);
        return;
      }
      sseText(['备用完成'])(req, res, body);
    },
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const events = await collectToolEvents(
      gateway.streamChatWithTools({
        messages: [{ role: 'user', content: '回退' }],
        tools: TOOLS,
        executeTool: async () => ({ ok: true, summary: 'ok', content: '结果' }),
      }),
    );
    assert.deepEqual(
      events.map((event) => event.type),
      ['tool_call', 'tool_result', 'text'],
    );
    assert.deepEqual(upstream.requests.map((item) => item.path), [
      '/primary/chat/completions',
      '/fallback/chat/completions',
      '/fallback/chat/completions',
    ]);
  } finally {
    await upstream.close();
  }

  // 主模型已返回工具调用并执行后第二轮失败：不回退备用
  let round = 0;
  const noFallback = await startUpstream({
    '/primary': (req, res, body) => {
      round += 1;
      if (round === 1) {
        sseToolCalls([{ index: 0, id: 'call_p', name: 'read_skill', arguments: '{"slug":"a"}' }])(req, res, body);
        return;
      }
      httpError(500)(req, res, body);
    },
    '/fallback': sseText(['不应出现']),
  });
  try {
    const gateway = gatewayFor(`${noFallback.baseUrl}/primary`, `${noFallback.baseUrl}/fallback`);
    const received: GatewayToolChatEvent[] = [];
    await assert.rejects(
      (async () => {
        for await (const event of gateway.streamChatWithTools({
          messages: [{ role: 'user', content: '第二轮失败' }],
          tools: TOOLS,
          executeTool: async () => ({ ok: true, summary: 'ok', content: '结果' }),
        })) {
          received.push(event);
        }
      })(),
      (error: unknown) => error instanceof UpstreamError && error.message === '模型服务返回错误（HTTP 500）',
    );
    assert.deepEqual(
      received.map((event) => event.type),
      ['tool_call', 'tool_result'],
    );
    assert.deepEqual(noFallback.requests.map((item) => item.path), [
      '/primary/chat/completions',
      '/primary/chat/completions',
    ]);
  } finally {
    await noFallback.close();
  }
});

test('streamChatWithTools：工具执行期间客户端中止抛 ChatAbortedError，不再发起下一轮', async () => {
  const upstream = await startUpstream({
    '/primary': sseToolCalls([{ index: 0, id: 'call_1', name: 'read_skill', arguments: '{"slug":"a"}' }]),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`);
    const controller = new AbortController();
    const gen = gateway.streamChatWithTools({
      messages: [{ role: 'user', content: '中止' }],
      tools: TOOLS,
      signal: controller.signal,
      executeTool: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { ok: true, summary: 'ok', content: '结果' };
      },
    });
    const first = await gen.next();
    assert.equal(first.value?.type, 'tool_call');
    const pending = gen.next();
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await assert.rejects(pending, ChatAbortedError);
    assert.equal(upstream.requests.length, 1);
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：写入工具确认允许后才产出 tool_call 并执行，结果以 role=tool 回传继续生成', async () => {
  let requestCount = 0;
  const upstream = await startUpstream({
    '/primary': (req, res, body) => {
      requestCount += 1;
      if (requestCount === 1) {
        sseToolCalls([{ index: 0, id: 'call_w', name: 'save_memory', arguments: '{"content":"喜欢喝咖啡"}' }])(req, res, body);
        return;
      }
      sseText(['已保存'])(req, res, body);
    },
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`);
    const created: { id: string; name: string; arguments: string }[] = [];
    const waited: { confirmationId: string; name: string }[] = [];
    const executed: string[] = [];
    const events = await collectToolEvents(
      gateway.streamChatWithTools({
        messages: [{ role: 'user', content: '帮我记住喜欢喝咖啡' }],
        tools: TOOLS,
        executeTool: async (call) => {
          executed.push(call.id);
          return { ok: true, summary: '已保存记忆', content: '已保存到当前助手的私有记忆：喜欢喝咖啡' };
        },
        shouldConfirm: () => true,
        createConfirmation: async (call) => {
          created.push(call);
          return { confirmationId: 'conf-1' };
        },
        waitForConfirmation: async (confirmationId, call) => {
          waited.push({ confirmationId, name: call.name });
          return { approved: true };
        },
      }),
    );
    assert.deepEqual(created, [{ id: 'call_w', name: 'save_memory', arguments: '{"content":"喜欢喝咖啡"}' }]);
    assert.deepEqual(waited, [{ confirmationId: 'conf-1', name: 'save_memory' }]);
    assert.deepEqual(executed, ['call_w']);
    assert.deepEqual(events, [
      {
        type: 'tool_confirmation',
        id: 'call_w',
        confirmationId: 'conf-1',
        name: 'save_memory',
        arguments: '{"content":"喜欢喝咖啡"}',
      },
      { type: 'tool_call', id: 'call_w', name: 'save_memory', arguments: '{"content":"喜欢喝咖啡"}' },
      { type: 'tool_result', id: 'call_w', name: 'save_memory', ok: true, summary: '已保存记忆' },
      { type: 'text', text: '已保存' },
    ]);
    const secondMessages = (upstream.requests[1].body as { messages: Record<string, unknown>[] }).messages;
    assert.deepEqual(secondMessages.slice(-1), [
      { role: 'tool', tool_call_id: 'call_w', content: '已保存到当前助手的私有记忆：喜欢喝咖啡' },
    ]);
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：用户拒绝时不产出 tool_call、不执行，tool_result 带 reason=denied 并回传拒绝说明继续生成', async () => {
  let requestCount = 0;
  const upstream = await startUpstream({
    '/primary': (req, res, body) => {
      requestCount += 1;
      if (requestCount === 1) {
        sseToolCalls([{ index: 0, id: 'call_w', name: 'save_memory', arguments: '{"content":"x"}' }])(req, res, body);
        return;
      }
      sseText(['好的，不保存'])(req, res, body);
    },
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`);
    let executions = 0;
    const events = await collectToolEvents(
      gateway.streamChatWithTools({
        messages: [{ role: 'user', content: '保存一下' }],
        tools: TOOLS,
        executeTool: async () => {
          executions += 1;
          return { ok: true, summary: '不应执行', content: '不应执行' };
        },
        shouldConfirm: () => true,
        createConfirmation: async () => ({ confirmationId: 'conf-deny' }),
        waitForConfirmation: async () => ({ approved: false, reason: 'denied' }),
      }),
    );
    assert.equal(executions, 0);
    assert.deepEqual(events, [
      { type: 'tool_confirmation', id: 'call_w', confirmationId: 'conf-deny', name: 'save_memory', arguments: '{"content":"x"}' },
      { type: 'tool_result', id: 'call_w', name: 'save_memory', ok: false, summary: '用户拒绝', reason: 'denied' },
      { type: 'text', text: '好的，不保存' },
    ]);
    const secondMessages = (upstream.requests[1].body as { messages: Record<string, unknown>[] }).messages;
    const toolMessage = secondMessages[secondMessages.length - 1] as { role: string; tool_call_id: string; content: string };
    assert.equal(toolMessage.role, 'tool');
    assert.equal(toolMessage.tool_call_id, 'call_w');
    assert.ok(toolMessage.content.includes('用户拒绝执行工具 save_memory'));
    // assistant(tool_calls) 仍在第二轮消息中
    assert.equal(secondMessages[1].role, 'assistant');
    assert.equal((secondMessages[1].tool_calls as unknown[]).length, 1);
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：确认超时时 tool_result 带 reason=timeout，不执行并继续生成', async () => {
  let requestCount = 0;
  const upstream = await startUpstream({
    '/primary': (req, res, body) => {
      requestCount += 1;
      if (requestCount === 1) {
        sseToolCalls([{ index: 0, id: 'call_w', name: 'append_daily_note', arguments: '{"content":"x"}' }])(req, res, body);
        return;
      }
      sseText(['确认超时了'])(req, res, body);
    },
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`);
    let executions = 0;
    const events = await collectToolEvents(
      gateway.streamChatWithTools({
        messages: [{ role: 'user', content: '记一下' }],
        tools: TOOLS,
        executeTool: async () => {
          executions += 1;
          return { ok: true, summary: '不应执行', content: '不应执行' };
        },
        shouldConfirm: () => true,
        createConfirmation: async () => ({ confirmationId: 'conf-timeout' }),
        waitForConfirmation: async () => ({ approved: false, reason: 'timeout' }),
      }),
    );
    assert.equal(executions, 0);
    assert.deepEqual(events, [
      {
        type: 'tool_confirmation',
        id: 'call_w',
        confirmationId: 'conf-timeout',
        name: 'append_daily_note',
        arguments: '{"content":"x"}',
      },
      { type: 'tool_result', id: 'call_w', name: 'append_daily_note', ok: false, summary: '确认超时', reason: 'timeout' },
      { type: 'text', text: '确认超时了' },
    ]);
    const secondMessages = (upstream.requests[1].body as { messages: Record<string, unknown>[] }).messages;
    const toolMessage = secondMessages[secondMessages.length - 1] as { content: string };
    assert.ok(toolMessage.content.includes('确认已超时'));
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：确认开始后上游失败不回退备用模型', async () => {
  let round = 0;
  const upstream = await startUpstream({
    '/primary': (req, res, body) => {
      round += 1;
      if (round === 1) {
        sseToolCalls([{ index: 0, id: 'call_w', name: 'save_memory', arguments: '{"content":"x"}' }])(req, res, body);
        return;
      }
      httpError(500)(req, res, body);
    },
    '/fallback': sseText(['不应出现']),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`, `${upstream.baseUrl}/fallback`);
    const received: GatewayToolChatEvent[] = [];
    await assert.rejects(
      (async () => {
        for await (const event of gateway.streamChatWithTools({
          messages: [{ role: 'user', content: '保存' }],
          tools: TOOLS,
          executeTool: async () => ({ ok: true, summary: '已保存', content: '结果' }),
          shouldConfirm: () => true,
          createConfirmation: async () => ({ confirmationId: 'conf-1' }),
          waitForConfirmation: async () => ({ approved: true }),
        })) {
          received.push(event);
        }
      })(),
      (error: unknown) => error instanceof UpstreamError && error.message === '模型服务返回错误（HTTP 500）',
    );
    assert.deepEqual(
      received.map((event) => event.type),
      ['tool_confirmation', 'tool_call', 'tool_result'],
    );
    assert.deepEqual(upstream.requests.map((item) => item.path), [
      '/primary/chat/completions',
      '/primary/chat/completions',
    ]);
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：等待确认期间中止抛 ChatAbortedError，不执行工具、不发起下一轮', async () => {
  const upstream = await startUpstream({
    '/primary': sseToolCalls([{ index: 0, id: 'call_w', name: 'save_memory', arguments: '{"content":"x"}' }]),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`);
    const controller = new AbortController();
    let executions = 0;
    const gen = gateway.streamChatWithTools({
      messages: [{ role: 'user', content: '保存' }],
      tools: TOOLS,
      signal: controller.signal,
      executeTool: async () => {
        executions += 1;
        return { ok: true, summary: '已保存', content: '结果' };
      },
      shouldConfirm: () => true,
      createConfirmation: async () => ({ confirmationId: 'conf-abort' }),
      waitForConfirmation: async (_confirmationId, _call) => {
        await new Promise<void>((resolve, reject) => {
          if (controller.signal.aborted) {
            reject(new ChatAbortedError());
            return;
          }
          controller.signal.addEventListener('abort', () => reject(new ChatAbortedError()), { once: true });
        });
        return { approved: true };
      },
    });
    const first = await gen.next();
    assert.equal(first.value?.type, 'tool_confirmation');
    const pending = gen.next();
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await assert.rejects(pending, ChatAbortedError);
    assert.equal(executions, 0);
    assert.equal(upstream.requests.length, 1);
  } finally {
    await upstream.close();
  }
});

test('streamChatWithTools：shouldConfirm 为 true 但缺少确认回调时抛 UpstreamError 且不执行工具', async () => {
  const upstream = await startUpstream({
    '/primary': sseToolCalls([{ index: 0, id: 'call_w', name: 'save_memory', arguments: '{"content":"x"}' }]),
  });
  try {
    const gateway = gatewayFor(`${upstream.baseUrl}/primary`);
    let executions = 0;
    await assert.rejects(
      collectToolEvents(
        gateway.streamChatWithTools({
          messages: [{ role: 'user', content: '保存' }],
          tools: TOOLS,
          executeTool: async () => {
            executions += 1;
            return { ok: true, summary: '已保存', content: '结果' };
          },
          shouldConfirm: () => true,
        }),
      ),
      (error: unknown) => error instanceof UpstreamError && error.message === '工具确认服务不可用',
    );
    assert.equal(executions, 0);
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
