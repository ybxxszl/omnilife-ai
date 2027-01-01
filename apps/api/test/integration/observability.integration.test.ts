import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp } from './helpers';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

test('场景 1：请求 ID 沿用合法入站值、非法或缺失生成新值；成功、错误与健康检查响应均带 X-Request-Id', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const plain = await request(ctx, 'GET', '/health');
    assert.equal(plain.status, 200);
    assert.deepEqual(await plain.json(), { status: 'ok' });
    const generated = plain.headers.get('x-request-id');
    assert.ok(generated, '响应应带 X-Request-Id');
    assert.match(generated, REQUEST_ID_PATTERN);
    assert.match(generated, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    const echoed = await request(ctx, 'GET', '/health', { headers: { 'X-Request-Id': 'req-integration-0001' } });
    assert.equal(echoed.headers.get('x-request-id'), 'req-integration-0001');

    const invalid = await request(ctx, 'GET', '/health', { headers: { 'X-Request-Id': 'bad id!' } });
    const replaced = invalid.headers.get('x-request-id');
    assert.ok(replaced);
    assert.notEqual(replaced, 'bad id!');
    assert.match(replaced, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    const unauthorized = await request(ctx, 'GET', '/auth/me', { cookie: undefined });
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get('x-request-id') ?? '', REQUEST_ID_PATTERN);

    const notFound = await request(ctx, 'GET', '/no-such-route');
    assert.equal(notFound.status, 404);
    assert.match(notFound.headers.get('x-request-id') ?? '', REQUEST_ID_PATTERN);
  } finally {
    await ctx.close();
  }
});

test('场景 2：深度健康检查公开可用；5xx 与 MCP 发现失败日志为结构化 JSON 且共用同一 requestId、不含令牌与内部地址', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const deep = await request(ctx, 'GET', '/health/deep');
    assert.equal(deep.status, 200);
    const body = (await deep.json()) as {
      status: string;
      checks: { database: { status: string; latencyMs: number } };
      time: string;
    };
    assert.equal(body.status, 'ok');
    assert.equal(body.checks.database.status, 'ok');
    assert.equal(typeof body.checks.database.latencyMs, 'number');
    assert.ok(body.checks.database.latencyMs >= 0);
    assert.equal(Number.isNaN(Date.parse(body.time)), false);
    assert.match(deep.headers.get('x-request-id') ?? '', REQUEST_ID_PATTERN);

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const created = await request(ctx, 'POST', '/mcp-servers', {
      cookie,
      body: { name: 'docs', url: 'http://127.0.0.1:1/mcp?key=url-secret', token: 'tok-secret-1' },
    });
    assert.equal(created.status, 201);
    const server = (await created.json()) as { id: string };

    const logs: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    let probe: Response;
    try {
      probe = await request(ctx, 'GET', `/mcp-servers/${server.id}/tools`, {
        cookie,
        headers: { 'X-Request-Id': 'req-mcp-probe-01' },
      });
    } finally {
      console.error = original;
    }
    assert.equal(probe.status, 502);
    assert.equal(probe.headers.get('x-request-id'), 'req-mcp-probe-01');
    assert.deepEqual(await probe.json(), { code: 'UPSTREAM_ERROR', message: '外部服务调用失败' });

    const records = logs.map((line) => JSON.parse(line) as Record<string, unknown>);
    const httpError = records.find((record) => record.event === 'http.error');
    assert.ok(httpError, '5xx 应记录 http.error 结构化日志');
    assert.equal(httpError.level, 'error');
    assert.equal(httpError.requestId, 'req-mcp-probe-01');
    assert.equal(httpError.method, 'GET');
    assert.equal(httpError.path, `/api/mcp-servers/${server.id}/tools`);
    assert.equal(httpError.status, 502);
    assert.equal(httpError.code, 'UPSTREAM_ERROR');
    assert.equal(typeof httpError.errorName, 'string');

    const discovery = records.find((record) => record.event === 'mcp.discovery_failed');
    assert.ok(discovery, 'MCP 发现失败应记录结构化日志');
    assert.equal(discovery.requestId, 'req-mcp-probe-01');
    assert.equal(discovery.server, 'docs');
    assert.equal(typeof discovery.errorName, 'string');

    const serialized = logs.join('\n');
    assert.equal(serialized.includes('tok-secret-1'), false);
    assert.equal(serialized.includes('url-secret'), false);
    assert.equal(serialized.includes('127.0.0.1'), false);
  } finally {
    await ctx.close();
  }
});
