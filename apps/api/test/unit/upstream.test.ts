import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ChatAbortedError,
  UpstreamError,
  UpstreamStreamEvent,
  UpstreamToolSpec,
  chatCompletionsUrl,
  completeChatCompletion,
  streamChatCompletion,
  streamChatCompletionWithTools,
} from '../../src/chat/upstream';

const encoder = new TextEncoder();

async function collect(gen: AsyncGenerator<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const value of gen) out.push(value);
  return out;
}

async function collectEvents(gen: AsyncGenerator<UpstreamStreamEvent>): Promise<UpstreamStreamEvent[]> {
  const out: UpstreamStreamEvent[] = [];
  for await (const value of gen) out.push(value);
  return out;
}

function sseResponse(
  chunks: string[],
  init: { status?: number; contentType?: string } = {},
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status: init.status ?? 200,
    headers: { 'content-type': init.contentType ?? 'text/event-stream; charset=utf-8' },
  });
}

const BASE = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-secret-key',
  model: 'test-model',
};

test('chatCompletionsUrl 拼接在 baseUrl 后', () => {
  assert.equal(chatCompletionsUrl('https://api.example.com/v1'), 'https://api.example.com/v1/chat/completions');
});

test('流式生成：请求形状正确（Bearer Key、model、全量 messages、stream:true），逐段产出并忽略 role-only / 空内容 / 末尾 [DONE]', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const chunks = [
    'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\ndata: {"choices":[{"del',
    'ta":{"content":"好"}}]}\n\n: keep-alive\n\n',
    'data: {"choices":[{"delta":{"content":""},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[]}\n\n',
    'data: [DONE]\n\n',
  ];
  const fetchImpl: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return sseResponse(chunks);
  };

  const messages = [
    { role: 'user' as const, content: '第一问' },
    { role: 'assistant' as const, content: '第一答' },
    { role: 'user' as const, content: '第二问' },
  ];
  const deltas = await collect(
    streamChatCompletion({ ...BASE, messages, fetchImpl }),
  );
  assert.deepEqual(deltas, ['你', '好']);

  assert.equal(capturedUrl, 'https://api.example.com/v1/chat/completions');
  assert.equal(capturedInit?.method, 'POST');
  const headers = capturedInit?.headers as Record<string, string>;
  assert.equal(headers.authorization, 'Bearer sk-secret-key');
  assert.equal(headers['content-type'], 'application/json');
  const body = JSON.parse(String(capturedInit?.body)) as { model: string; messages: { role: string; content: string }[]; stream: boolean };
  assert.equal(body.model, 'test-model');
  assert.equal(body.stream, true);
  assert.deepEqual(body.messages, messages);
  assert.deepEqual(Object.keys(body).sort(), ['messages', 'model', 'stream']);
  assert.equal(body.messages.every((message) => message.role === 'user' || message.role === 'assistant'), true);
});

test('上游返回非 2xx：抛出 UpstreamError 且只含 HTTP 状态，不回显 Key 或上游响应体', async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response('{"error":"invalid api key sk-secret-key leaked-body"}', {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  await assert.rejects(
    collect(streamChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl })),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.message, '模型服务返回错误（HTTP 401）');
      assert.equal(error.message.includes('sk-secret-key'), false);
      assert.equal(error.message.includes('leaked-body'), false);
      return true;
    },
  );
});

test('上游未返回 text/event-stream：抛出 UpstreamError', async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response('{"choices":[{"message":{"content":"hi"}}]}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  await assert.rejects(
    collect(streamChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl })),
    /未返回流式响应/,
  );
});

test('流内错误事件或非法 JSON：抛出 UpstreamError', async () => {
  const errorEvent: typeof fetch = async () => sseResponse(['event: error\ndata: {"message":"boom"}\n\n']);
  await assert.rejects(
    collect(streamChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl: errorEvent })),
    (error: unknown) => error instanceof UpstreamError && error.message === '模型服务返回错误',
  );

  const errorPayload: typeof fetch = async () => sseResponse(['data: {"error":{"message":"bad"}}\n\n']);
  await assert.rejects(
    collect(streamChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl: errorPayload })),
    (error: unknown) => error instanceof UpstreamError && !error.message.includes('bad'),
  );

  const invalidJson: typeof fetch = async () => sseResponse(['data: {not-json}\n\n']);
  await assert.rejects(
    collect(streamChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl: invalidJson })),
    /无法解析/,
  );
});

test('流未以 [DONE] 结束但干净关闭：已产出内容正常结束', async () => {
  const fetchImpl: typeof fetch = async () =>
    sseResponse(['data: {"choices":[{"delta":{"content":"部分"}}]}\n\n']);
  const deltas = await collect(
    streamChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl }),
  );
  assert.deepEqual(deltas, ['部分']);
});

test('客户端中止：抛出 ChatAbortedError（不算上游错误）', async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    const signal = init?.signal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n'));
        signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true });
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const controller = new AbortController();
  const gen = streamChatCompletion({
    ...BASE,
    messages: [{ role: 'user', content: 'hi' }],
    signal: controller.signal,
    fetchImpl,
  });
  assert.equal((await gen.next()).value, '第一段');
  const pending = gen.next();
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  await assert.rejects(pending, ChatAbortedError);
});

test('首包超时：抛出 UpstreamError（响应超时）', async () => {
  const fetchImpl: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  await assert.rejects(
    collect(
      streamChatCompletion({
        ...BASE,
        messages: [{ role: 'user', content: 'hi' }],
        firstByteTimeoutMs: 20,
        fetchImpl,
      }),
    ),
    (error: unknown) => error instanceof UpstreamError && error.message === '模型服务响应超时',
  );
});

test('流空闲超时：抛出 UpstreamError（响应超时），已产出的内容已返回', async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    const signal = init?.signal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"开头"}}]}\n\n'));
        signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true });
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const gen = streamChatCompletion({
    ...BASE,
    messages: [{ role: 'user', content: 'hi' }],
    idleTimeoutMs: 20,
    fetchImpl,
  });
  const received: string[] = [];
  await assert.rejects(
    (async () => {
      for await (const delta of gen) received.push(delta);
    })(),
    (error: unknown) => error instanceof UpstreamError && error.message === '模型服务响应超时',
  );
  assert.deepEqual(received, ['开头']);
});

test('连接失败（非中止非超时）：抛出 UpstreamError（无法连接模型服务）', async () => {
  const fetchImpl: typeof fetch = async () => {
    throw new Error('ECONNREFUSED 127.0.0.1:1');
  };
  await assert.rejects(
    collect(streamChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl })),
    (error: unknown) =>
      error instanceof UpstreamError &&
      error.message === '无法连接模型服务' &&
      !error.message.includes('ECONNREFUSED'),
  );
});

test('带工具流式请求：请求体携带 tools；解析 delta.tool_calls 增量并在流结束后产出 tool_calls 事件', async () => {
  let capturedInit: RequestInit | undefined;
  const chunks = [
    'data: {"choices":[{"delta":{"content":"先查一下"}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_skill","arguments":"{\\"sl"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ug\\":\\"alpha\\"}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_2","type":"function","function":{"name":"get_current_time","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const fetchImpl: typeof fetch = async (_input, init) => {
    capturedInit = init;
    return sseResponse(chunks);
  };
  const tools: UpstreamToolSpec[] = [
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
  const messages = [{ role: 'user' as const, content: '帮我看看技能' }];
  const events = await collectEvents(streamChatCompletionWithTools({ ...BASE, messages, tools, fetchImpl }));
  assert.deepEqual(events, [
    { type: 'text', text: '先查一下' },
    {
      type: 'tool_calls',
      calls: [
        { id: 'call_1', type: 'function', function: { name: 'read_skill', arguments: '{"slug":"alpha"}' } },
        { id: 'call_2', type: 'function', function: { name: 'get_current_time', arguments: '{}' } },
      ],
    },
  ]);
  const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
  assert.deepEqual(body.tools, tools);
  assert.deepEqual(Object.keys(body).sort(), ['messages', 'model', 'stream', 'tools']);

  // 既有 streamChatCompletion 忽略工具调用，只产出文本
  const fetchImplAgain: typeof fetch = async () => sseResponse(chunks);
  const texts = await collect(streamChatCompletion({ ...BASE, messages, tools, fetchImpl: fetchImplAgain }));
  assert.deepEqual(texts, ['先查一下']);
});

test('带工具流式请求：未传 tools 时请求体不含 tools；缺失 id 的工具调用回退 call_<index>，非法条目被跳过', async () => {
  let capturedBody: Record<string, unknown> = {};
  const chunks = [
    'data: {"choices":[{"delta":{"tool_calls":[null,{"index":0,"function":{"name":"get_current_time","arguments":"{}"}}]}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const fetchImpl: typeof fetch = async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return sseResponse(chunks);
  };
  const events = await collectEvents(
    streamChatCompletionWithTools({
      ...BASE,
      messages: [{ role: 'user', content: '几点了' }],
      fetchImpl,
    }),
  );
  assert.equal('tools' in capturedBody, false);
  assert.deepEqual(events, [
    {
      type: 'tool_calls',
      calls: [{ id: 'call_0', type: 'function', function: { name: 'get_current_time', arguments: '{}' } }],
    },
  ]);
});

test('非流式补全：请求形状正确（Bearer Key、stream:false、可选 max_tokens/temperature 仅在传入时携带）并返回去空白后的内容', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const fetchImpl: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '  提炼结果  ' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const messages = [
    { role: 'system' as const, content: '你是提炼助手' },
    { role: 'user' as const, content: '提炼这段对话' },
  ];

  const content = await completeChatCompletion({ ...BASE, messages, fetchImpl });
  assert.equal(content, '提炼结果');
  assert.equal(capturedUrl, 'https://api.example.com/v1/chat/completions');
  assert.equal(capturedInit?.method, 'POST');
  const headers = capturedInit?.headers as Record<string, string>;
  assert.equal(headers.authorization, 'Bearer sk-secret-key');
  assert.equal(headers['content-type'], 'application/json');
  assert.equal(headers.accept, 'application/json');
  const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
  assert.equal(body.model, 'test-model');
  assert.equal(body.stream, false);
  assert.deepEqual(body.messages, messages);
  assert.deepEqual(Object.keys(body).sort(), ['messages', 'model', 'stream']);

  let optionalBody: Record<string, unknown> = {};
  const withOptional: typeof fetch = async (_input, init) => {
    optionalBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  assert.equal(
    await completeChatCompletion({ ...BASE, messages, maxTokens: 256, temperature: 0.2, fetchImpl: withOptional }),
    'ok',
  );
  assert.equal(optionalBody.max_tokens, 256);
  assert.equal(optionalBody.temperature, 0.2);
});

test('非流式补全：非 2xx 抛出脱敏 UpstreamError（只含 HTTP 状态）', async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response('{"error":"invalid api key sk-secret-key leaked-body"}', {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  await assert.rejects(
    completeChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl }),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.message, '模型服务返回错误（HTTP 500）');
      assert.equal(error.message.includes('sk-secret-key'), false);
      assert.equal(error.message.includes('leaked-body'), false);
      return true;
    },
  );
});

test('非流式补全：非法 JSON、error 字段、无 choices、空内容均映射为脱敏 UpstreamError', async () => {
  const respond = (raw: string, status = 200): typeof fetch => async () =>
    new Response(raw, { status, headers: { 'content-type': 'application/json' } });

  await assert.rejects(
    completeChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl: respond('{not-json') }),
    (error: unknown) => error instanceof UpstreamError && error.message === '模型服务返回的数据无法解析',
  );
  await assert.rejects(
    completeChatCompletion({
      ...BASE,
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: respond('{"error":{"message":"secret upstream detail"}}'),
    }),
    (error: unknown) => error instanceof UpstreamError && error.message === '模型服务返回错误',
  );
  await assert.rejects(
    completeChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl: respond('{"choices":[]}') }),
    (error: unknown) => error instanceof UpstreamError && error.message === '模型服务未返回内容',
  );
  await assert.rejects(
    completeChatCompletion({
      ...BASE,
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: respond('{"choices":[{"message":{"content":"   "}}]}'),
    }),
    (error: unknown) => error instanceof UpstreamError && error.message === '模型服务未返回内容',
  );
});

test('非流式补全：总超时抛出 UpstreamError（响应超时）', async () => {
  const fetchImpl: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  await assert.rejects(
    completeChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], timeoutMs: 20, fetchImpl }),
    (error: unknown) => error instanceof UpstreamError && error.message === '模型服务响应超时',
  );
});

test('非流式补全：客户端中止抛出 ChatAbortedError；连接失败抛出 UpstreamError（无法连接模型服务）', async () => {
  const fetchImpl: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  const controller = new AbortController();
  const pending = completeChatCompletion({
    ...BASE,
    messages: [{ role: 'user', content: 'hi' }],
    signal: controller.signal,
    fetchImpl,
  });
  controller.abort();
  await assert.rejects(pending, ChatAbortedError);

  const refusing: typeof fetch = async () => {
    throw new Error('ECONNREFUSED 127.0.0.1:1');
  };
  await assert.rejects(
    completeChatCompletion({ ...BASE, messages: [{ role: 'user', content: 'hi' }], fetchImpl: refusing }),
    (error: unknown) =>
      error instanceof UpstreamError &&
      error.message === '无法连接模型服务' &&
      !error.message.includes('ECONNREFUSED'),
  );
});
