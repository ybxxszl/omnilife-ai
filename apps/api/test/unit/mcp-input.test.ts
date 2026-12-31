import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MCP_DESCRIPTION_MAX,
  MCP_TOOL_NAME_MAX,
  cleanMcpDescription,
  formatMcpToolResult,
  normalizeMcpInputSchema,
  pickJsonRpcFromSse,
  pickJsonRpcMessage,
  sanitizeMcpToolName,
  validateMcpServerCreate,
  validateMcpServerName,
  validateMcpServerPatch,
  validateMcpServerUrl,
  validateMcpToken,
} from '../../src/mcp/mcp-input';

test('服务名校验：小写字母开头、1–24 字符，仅小写字母数字下划线连字符', () => {
  assert.equal(validateMcpServerName('docs'), 'docs');
  assert.equal(validateMcpServerName('  docs-1_a '), 'docs-1_a');
  assert.equal(validateMcpServerName('a'.repeat(24)), 'a'.repeat(24));
  for (const raw of ['', ' ', 'Docs', '1docs', 'doc s', 'a'.repeat(25), '-docs', '文档', null, 1]) {
    assert.equal(validateMcpServerName(raw), null, `应拒绝 ${String(raw)}`);
  }
});

test('URL 校验：仅 http/https，拒绝内嵌凭据、hash、非 http 与超长', () => {
  assert.equal(validateMcpServerUrl('http://127.0.0.1:8080/mcp'), 'http://127.0.0.1:8080/mcp');
  assert.equal(validateMcpServerUrl('https://mcp.example.com/sse?x=1'), 'https://mcp.example.com/sse?x=1');
  for (const raw of [
    '',
    'ftp://example.com/mcp',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@example.com/mcp',
    'https://example.com/mcp#frag',
    'not a url',
    `https://example.com/${'a'.repeat(500)}`,
    'https://example.com/mcp\ninject',
    null,
  ]) {
    assert.equal(validateMcpServerUrl(raw), null, `应拒绝 ${String(raw)}`);
  }
});

test('令牌校验：去空白后 1–2000 字符，拒绝控制字符与空串', () => {
  assert.equal(validateMcpToken('  secret-token  '), 'secret-token');
  assert.equal(validateMcpToken('a'.repeat(2000)), 'a'.repeat(2000));
  for (const raw of ['', '   ', 'a\nb', 'a\u0000b', 'a'.repeat(2001), null, 123]) {
    assert.equal(validateMcpToken(raw), null, `应拒绝 ${String(raw)}`);
  }
});

test('创建/更新请求体校验：字段白名单、必填项与令牌三态', () => {
  assert.deepEqual(validateMcpServerCreate({ name: 'docs', url: 'https://example.com/mcp' }), {
    name: 'docs',
    url: 'https://example.com/mcp',
    token: null,
    enabled: true,
  });
  assert.deepEqual(
    validateMcpServerCreate({ name: 'docs', url: 'http://127.0.0.1/mcp', token: 'tok', enabled: false }),
    { name: 'docs', url: 'http://127.0.0.1/mcp', token: 'tok', enabled: false },
  );
  assert.deepEqual(validateMcpServerCreate({ name: 'docs', url: 'https://example.com/mcp', token: null }), {
    name: 'docs',
    url: 'https://example.com/mcp',
    token: null,
    enabled: true,
  });
  for (const body of [
    null,
    [],
    {},
    { name: 'docs' },
    { url: 'https://example.com/mcp' },
    { name: 'Bad', url: 'https://example.com/mcp' },
    { name: 'docs', url: 'ftp://example.com/mcp' },
    { name: 'docs', url: 'https://example.com/mcp', token: '' },
    { name: 'docs', url: 'https://example.com/mcp', enabled: 'true' },
    { name: 'docs', url: 'https://example.com/mcp', extra: 1 },
  ]) {
    assert.equal(validateMcpServerCreate(body), null);
  }

  // PATCH：token 省略保持、null 清除、字符串设置；空体与未知字段非法
  assert.deepEqual(validateMcpServerPatch({ enabled: false }), { enabled: false });
  assert.deepEqual(validateMcpServerPatch({ token: null }), { token: null });
  assert.deepEqual(validateMcpServerPatch({ token: 'new-token' }), { token: 'new-token' });
  assert.deepEqual(validateMcpServerPatch({ name: 'new-name', url: 'https://example.com/v2' }), {
    name: 'new-name',
    url: 'https://example.com/v2',
  });
  for (const body of [null, [], {}, { token: '' }, { enabled: 1 }, { name: 'Bad' }, { unknown: true }]) {
    assert.equal(validateMcpServerPatch(body), null);
  }
});

test('工具命名：mcp__服务器__清洗后工具名，转小写、非法字符替换、超长截断且满足工具名规则', () => {
  assert.equal(sanitizeMcpToolName('docs', 'search'), 'mcp__docs__search');
  assert.equal(sanitizeMcpToolName('docs', 'Search.Docs v2'), 'mcp__docs__search_docs_v2');
  assert.equal(sanitizeMcpToolName('docs', '中文'), 'mcp__docs____');
  assert.equal(sanitizeMcpToolName('docs', ''), 'mcp__docs__tool');
  const long = sanitizeMcpToolName('a'.repeat(24), 'b'.repeat(200));
  assert.equal(long.length, MCP_TOOL_NAME_MAX);
  assert.match(long, /^mcp__a{24}__b+$/);
  assert.match(sanitizeMcpToolName('docs', 'x'.repeat(100)), /^[a-z][a-z0-9_-]*$/);
});

test('工具说明与参数 schema 规范化：折叠空白、截断、空回退与非法 schema 回退', () => {
  assert.equal(cleanMcpDescription('  搜索\n  文档\t内容  '), '搜索 文档 内容');
  assert.equal(cleanMcpDescription(''), '外部 MCP 工具');
  assert.equal(cleanMcpDescription(undefined), '外部 MCP 工具');
  const long = cleanMcpDescription('长'.repeat(MCP_DESCRIPTION_MAX + 50));
  assert.equal(long.length, MCP_DESCRIPTION_MAX);
  assert.ok(long.endsWith('…'));

  assert.deepEqual(normalizeMcpInputSchema({ type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }), {
    type: 'object',
    properties: { q: { type: 'string' } },
    required: ['q'],
  });
  assert.deepEqual(normalizeMcpInputSchema({ properties: { q: { type: 'string' } } }), {
    type: 'object',
    properties: { q: { type: 'string' } },
  });
  assert.deepEqual(normalizeMcpInputSchema(null), {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  });
  assert.deepEqual(normalizeMcpInputSchema({ type: 'string' }), {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  });
  assert.deepEqual(normalizeMcpInputSchema({ type: 'object', properties: { big: 'x'.repeat(25000) } }), {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  });
});

test('JSON-RPC 响应解析：JSON 与 SSE（含多事件、批量数组、注释与非法行）', () => {
  assert.deepEqual(pickJsonRpcMessage({ jsonrpc: '2.0', id: 1, result: { ok: true } }, 1), {
    jsonrpc: '2.0',
    id: 1,
    result: { ok: true },
  });
  assert.equal(pickJsonRpcMessage({ jsonrpc: '2.0', id: 2, result: {} }, 1), null);
  assert.deepEqual(pickJsonRpcMessage([{ id: 1, result: {} }, { id: 2, result: { two: true } }], 2), {
    id: 2,
    result: { two: true },
  });
  assert.equal(pickJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/message' }, 1), null);

  const sse = [
    ': keep-alive',
    'event: message',
    'data: {"jsonrpc":"2.0","method":"notifications/progress"}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0",',
    'data: "id":2,"result":{"tools":[]}}',
    '',
  ].join('\n');
  assert.deepEqual(pickJsonRpcFromSse(sse, 2), { jsonrpc: '2.0', id: 2, result: { tools: [] } });
  assert.equal(pickJsonRpcFromSse(sse, 9), null);
  assert.equal(pickJsonRpcFromSse('data: not-json\n\n', 2), null);
  assert.deepEqual(pickJsonRpcFromSse('data: {"id":3,"error":{"code":-32601}}\n\n', 3), {
    id: 3,
    error: { code: -32601 },
  });
});

test('tools/call 结果格式化：文本项拼接、非文本占位、isError 保留、空结果占位', () => {
  assert.deepEqual(formatMcpToolResult({ content: [{ type: 'text', text: '第一行' }, { type: 'text', text: '第二行' }] }), {
    text: '第一行\n第二行',
    isError: false,
  });
  assert.deepEqual(
    formatMcpToolResult({
      content: [
        { type: 'text', text: '结果' },
        { type: 'image', data: 'xxx', mimeType: 'image/png' },
        { type: 'resource', resource: {} },
        { type: 'audio', data: 'x' },
        { type: 'unknown' },
      ],
      isError: true,
    }),
    { text: '结果\n[图片内容]\n[资源内容]\n[音频内容]\n[非文本内容]', isError: true },
  );
  assert.deepEqual(formatMcpToolResult({ content: [] }), { text: '（无返回内容）', isError: false });
  assert.deepEqual(formatMcpToolResult(null), { text: '（无返回内容）', isError: false });
});
