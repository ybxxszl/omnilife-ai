import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { ChatAbortedError } from '../../src/chat/upstream';
import { McpClientError, McpEndpoint, callMcpTool, fetchMcpTools } from '../../src/mcp/mcp-client';

interface McpRecordedRequest {
  method: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown> | null;
}

interface FakeMcpServer {
  url: string;
  state: {
    requests: McpRecordedRequest[];
    /** 响应 tools/list 与 tools/call 时使用 SSE 而不是 JSON。 */
    sse?: boolean;
    /** 对 tools/call 的指定远程工具名延迟响应毫秒。 */
    delayMs?: number;
    /** tools/list 第二页的工具。 */
    page2?: boolean;
  };
  close(): Promise<void>;
}

async function startFakeMcpServer(): Promise<FakeMcpServer> {
  const state: FakeMcpServer['state'] = { requests: [] };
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
      state.requests.push({ method: req.method ?? '', headers: req.headers, body });
      const method = typeof body?.method === 'string' ? body.method : '';
      const id = body?.id;

      const json = (payload: unknown, headers: Record<string, string> = {}): void => {
        res.writeHead(200, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(payload));
      };
      const reply = (result: unknown, headers: Record<string, string> = {}): void => {
        const message = { jsonrpc: '2.0', id, result };
        if (state.sse) {
          res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', ...headers });
          res.write(': keep-alive\n\n');
          res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
          res.end();
        } else {
          json(message, headers);
        }
      };

      if (method === 'initialize') {
        reply({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake' } }, { 'mcp-session-id': 'sess-1' });
        return;
      }
      if (method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (method === 'tools/list') {
        const params = (body?.params ?? {}) as Record<string, unknown>;
        if (typeof params.cursor === 'string') {
          reply({ tools: [{ name: 'echo', description: '回显输入', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] });
          return;
        }
        const firstPage = [
          { name: 'Search.Docs', description: '搜索\n  文档', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } },
          { name: 123 },
        ];
        reply(state.page2 ? { tools: firstPage, nextCursor: 'p2' } : { tools: firstPage });
        return;
      }
      if (method === 'tools/call') {
        const params = (body?.params ?? {}) as Record<string, unknown>;
        const name = typeof params.name === 'string' ? params.name : '';
        const respond = (): void => {
          if (name === 'fail') {
            reply({ content: [{ type: 'text', text: '远程失败原因' }], isError: true });
            return;
          }
          if (name === 'rpcerror') {
            json({ jsonrpc: '2.0', id, error: { code: -32602, message: 'bad params' } });
            return;
          }
          if (name === 'http500') {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end('{"error":"secret internal detail"}');
            return;
          }
          if (name === 'redirect') {
            res.writeHead(302, { location: 'http://127.0.0.1:1/other' });
            res.end();
            return;
          }
          if (name === 'badbody') {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('not json');
            return;
          }
          reply({
            content: [
              { type: 'text', text: `远程收到 ${JSON.stringify(params.arguments)}` },
              { type: 'image', data: 'x', mimeType: 'image/png' },
            ],
          });
        };
        if (state.delayMs && state.delayMs > 0) setTimeout(respond, state.delayMs);
        else respond();
        return;
      }
      json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    state,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function endpoint(url: string, overrides: Partial<McpEndpoint> = {}): McpEndpoint {
  return { name: 'fake', url, token: 'secret-token-123', timeoutMs: 2000, ...overrides };
}

test('fetchMcpTools：initialize → notifications/initialized → tools/list 分页，携带会话头与令牌', async () => {
  const server = await startFakeMcpServer();
  server.state.page2 = true;
  try {
    const tools = await fetchMcpTools(endpoint(server.url));
    assert.deepEqual(
      tools.map((tool) => ({ remoteName: tool.remoteName, description: tool.description })),
      [
        { remoteName: 'Search.Docs', description: '搜索 文档' },
        { remoteName: 'echo', description: '回显输入' },
      ],
    );
    assert.deepEqual(tools[0].inputSchema, {
      type: 'object',
      properties: { q: { type: 'string' } },
      required: ['q'],
    });
    assert.equal(tools[1].description, '回显输入');

    const methods = server.state.requests.map((request) => request.body?.method);
    assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/list']);
    const init = server.state.requests[0];
    assert.equal(init.headers.authorization, 'Bearer secret-token-123');
    const initParams = init.body?.params as Record<string, unknown>;
    assert.equal(initParams.protocolVersion, '2025-03-26');
    assert.deepEqual(initParams.clientInfo, { name: 'omnilife-ai', version: '0.1.0' });
    assert.equal(init.headers['mcp-session-id'], undefined);
    const notification = server.state.requests[1];
    assert.equal(notification.body?.id, undefined);
    assert.equal(notification.headers['mcp-session-id'], 'sess-1');
    const firstList = server.state.requests[2];
    assert.equal(firstList.headers['mcp-session-id'], 'sess-1');
    assert.deepEqual(firstList.body?.params, {});
    const secondList = server.state.requests[3];
    assert.deepEqual(secondList.body?.params, { cursor: 'p2' });
  } finally {
    await server.close();
  }
});

test('fetchMcpTools：兼容 text/event-stream 响应（含注释行与多事件）', async () => {
  const server = await startFakeMcpServer();
  server.state.sse = true;
  try {
    const tools = await fetchMcpTools(endpoint(server.url));
    assert.deepEqual(tools.map((tool) => tool.remoteName), ['Search.Docs']);
  } finally {
    await server.close();
  }
});

test('callMcpTool：发送 tools/call 参数，文本项拼接、非文本占位、isError 映射为 ok=false', async () => {
  const server = await startFakeMcpServer();
  try {
    const ok = await callMcpTool(endpoint(server.url), 'search', { q: '咖啡' });
    assert.equal(ok.ok, true);
    assert.equal(ok.text, '远程收到 {"q":"咖啡"}\n[图片内容]');
    const call = server.state.requests.find((request) => request.body?.method === 'tools/call');
    assert.deepEqual(call?.body?.params, { name: 'search', arguments: { q: '咖啡' } });
    assert.equal(call?.headers.authorization, 'Bearer secret-token-123');

    const failed = await callMcpTool(endpoint(server.url), 'fail', {});
    assert.equal(failed.ok, false);
    assert.equal(failed.text, '远程失败原因');
  } finally {
    await server.close();
  }
});

test('错误归一：HTTP 500、重定向、JSON-RPC error、非法响应体、超时与连接失败均抛 McpClientError 且不泄露细节', async () => {
  const server = await startFakeMcpServer();
  try {
    const cases: { name: string; kind: string }[] = [
      { name: 'http500', kind: 'http' },
      { name: 'redirect', kind: 'http' },
      { name: 'rpcerror', kind: 'rpc' },
      { name: 'badbody', kind: 'protocol' },
    ];
    for (const item of cases) {
      await assert.rejects(callMcpTool(endpoint(server.url), item.name, {}), (error: unknown) => {
        assert.ok(error instanceof McpClientError);
        assert.equal(error.kind, item.kind);
        assert.equal(error.message.includes('secret-token-123'), false);
        assert.equal(error.message.includes('internal detail'), false);
        return true;
      });
    }

    // 超时
    server.state.delayMs = 300;
    await assert.rejects(callMcpTool(endpoint(server.url, { timeoutMs: 60 }), 'slow', {}), (error: unknown) => {
      return error instanceof McpClientError && error.kind === 'timeout';
    });
    server.state.delayMs = 0;

    // 连接失败
    await assert.rejects(callMcpTool(endpoint('http://127.0.0.1:1/mcp'), 'search', {}), (error: unknown) => {
      return error instanceof McpClientError && error.kind === 'network';
    });
  } finally {
    await server.close();
  }
});

test('中止：调用方中止时抛 ChatAbortedError（已中止与等待响应期间）', async () => {
  const server = await startFakeMcpServer();
  try {
    const already = new AbortController();
    already.abort();
    await assert.rejects(callMcpTool(endpoint(server.url), 'search', {}, already.signal), ChatAbortedError);
    assert.equal(server.state.requests.length, 0);

    server.state.delayMs = 500;
    const controller = new AbortController();
    const pending = callMcpTool(endpoint(server.url), 'slow', {}, controller.signal);
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(pending, ChatAbortedError);
  } finally {
    await server.close();
  }
});
