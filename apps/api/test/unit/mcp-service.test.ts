import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { loadConfig } from '../../src/config';
import { McpClientError } from '../../src/mcp/mcp-client';
import { McpService, mapMcpRemoteTools } from '../../src/mcp/mcp.service';
import { PrismaService } from '../../src/prisma.service';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test',
  APP_ORIGIN: 'http://localhost:3000',
  MCP_ENABLED: 'true',
  MCP_TIMEOUT_MS: '2000',
} as NodeJS.ProcessEnv;

interface FakeMcpServerRow {
  id: string;
  workspaceId: string;
  name: string;
  url: string;
  token: string | null;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function createFakePrisma(rows: FakeMcpServerRow[]) {
  const calls: { findManyWhere?: Record<string, unknown>; updateData?: Record<string, unknown> } = {};
  let sequence = rows.length;
  const matchesWhere = (row: FakeMcpServerRow, where: Record<string, unknown>): boolean => {
    for (const [key, value] of Object.entries(where)) {
      if (key === 'NOT') {
        const inner = value as Record<string, unknown>;
        if (row.id === inner.id) return false;
        continue;
      }
      if (value === undefined) continue;
      if ((row as unknown as Record<string, unknown>)[key] !== value) return false;
    }
    return true;
  };
  const prisma = {
    mcpServer: {
      findMany: async (args: { where: Record<string, unknown> }) => {
        calls.findManyWhere = args.where;
        return rows.filter((row) => matchesWhere(row, args.where));
      },
      findFirst: async (args: { where: Record<string, unknown> }) => {
        return rows.find((row) => matchesWhere(row, args.where)) ?? null;
      },
      create: async (args: { data: Partial<FakeMcpServerRow> }) => {
        sequence += 1;
        const now = new Date();
        const created: FakeMcpServerRow = {
          id: `server-${sequence}`,
          workspaceId: String(args.data.workspaceId),
          name: String(args.data.name),
          url: String(args.data.url),
          token: args.data.token ?? null,
          enabled: args.data.enabled ?? true,
          createdAt: now,
          updatedAt: now,
        };
        rows.push(created);
        return created;
      },
      update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        calls.updateData = args.data;
        const target = rows.find((row) => row.id === args.where.id);
        if (!target) throw new Error('missing');
        for (const [key, value] of Object.entries(args.data)) {
          (target as unknown as Record<string, unknown>)[key] = value;
        }
        target.updatedAt = new Date();
        return target;
      },
      delete: async (args: { where: { id: string } }) => {
        const index = rows.findIndex((row) => row.id === args.where.id);
        if (index >= 0) rows.splice(index, 1);
        return { id: args.where.id };
      },
    },
  };
  return { prisma: prisma as unknown as PrismaService, calls };
}

interface FakeMcpServer {
  url: string;
  state: { initializeCount: number; calls: Record<string, unknown>[]; tools: { name: string; description?: string }[] };
  close(): Promise<void>;
}

async function startFakeMcpServer(): Promise<FakeMcpServer> {
  const state: FakeMcpServer['state'] = {
    initializeCount: 0,
    calls: [],
    tools: [
      { name: 'search', description: '搜索文档' },
      { name: 'echo', description: '' },
    ],
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const method = typeof body.method === 'string' ? body.method : '';
      const id = body.id;
      const json = (payload: unknown, headers: Record<string, string> = {}): void => {
        res.writeHead(200, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(payload));
      };
      if (method === 'initialize') {
        state.initializeCount += 1;
        json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-03-26' } }, { 'mcp-session-id': 's1' });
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
            tools: state.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: { type: 'object', properties: {} },
            })),
          },
        });
        return;
      }
      if (method === 'tools/call') {
        state.calls.push((body.params ?? {}) as Record<string, unknown>);
        json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '远程结果' }] } });
        return;
      }
      json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown' } });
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

function serverRow(overrides: Partial<FakeMcpServerRow> & { id: string }): FakeMcpServerRow {
  const now = new Date('2026-12-31T00:00:00Z');
  return {
    workspaceId: 'personal',
    name: 'docs',
    url: 'https://example.com/mcp',
    token: 'secret-token-xyz',
    enabled: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function service(rows: FakeMcpServerRow[], env: Record<string, string> = {}) {
  const { prisma, calls } = createFakePrisma(rows);
  const config = loadConfig({ ...BASE_ENV, ...env });
  return { mcp: new McpService(prisma, config), calls, rows };
}

test('mapMcpRemoteTools：命名空间命名、kind=write、同服务重名跳过', () => {
  const mapped = mapMcpRemoteTools('docs', [
    { remoteName: 'Search.Docs', description: '搜索', inputSchema: { type: 'object', properties: {} } },
    { remoteName: 'search.docs', description: '重复', inputSchema: { type: 'object', properties: {} } },
    { remoteName: 'echo', description: '回显', inputSchema: {} },
  ]);
  assert.deepEqual(mapped.map((tool) => tool.name), ['mcp__docs__search_docs', 'mcp__docs__echo']);
  assert.equal(mapped[0].kind, 'write');
  assert.deepEqual(mapped[0].mcp, { serverName: 'docs', remoteName: 'Search.Docs' });
  assert.deepEqual(mapped[0].parameters, { type: 'object', properties: {} });
});

test('服务配置 CRUD：校验、重名、令牌只写不读、跨空间 404', async () => {
  const rows: FakeMcpServerRow[] = [serverRow({ id: 's1' })];
  const { mcp, calls } = service(rows);

  const list = await mcp.listServers('personal');
  assert.equal(list.length, 1);
  assert.equal(list[0].hasToken, true);
  assert.equal(JSON.stringify(list).includes('secret-token-xyz'), false);
  assert.equal('token' in list[0], false);

  // 校验失败
  await assert.rejects(mcp.createServer('personal', { name: 'Bad', url: 'https://example.com/mcp' }), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 400;
  });
  await assert.rejects(mcp.createServer('personal', { name: 'docs', url: 'https://example.com/mcp' }), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 400;
  });

  // 创建：省略 token 视为未设置
  const created = await mcp.createServer('personal', { name: 'notes', url: 'http://127.0.0.1:9999/mcp' });
  assert.equal(created.name, 'notes');
  assert.equal(created.hasToken, false);
  assert.equal(created.enabled, true);
  const withToken = await mcp.createServer('personal', {
    name: 'wiki',
    url: 'https://wiki.example.com/mcp',
    token: 'tok-wiki',
    enabled: false,
  });
  assert.equal(withToken.hasToken, true);
  assert.equal(withToken.enabled, false);

  // 更新：空体 400、他空间/不存在 404、重名 400
  await assert.rejects(mcp.updateServer('personal', 's1', {}), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 400;
  });
  await assert.rejects(mcp.updateServer('personal', 'missing', { enabled: false }), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 404;
  });
  await assert.rejects(mcp.updateServer('other', 's1', { enabled: false }), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 404;
  });
  await assert.rejects(mcp.updateServer('personal', 's1', { name: 'notes' }), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 400;
  });

  // 令牌三态：省略保持、null 清除、字符串设置
  await mcp.updateServer('personal', 's1', { enabled: false });
  assert.equal(calls.updateData?.token, undefined);
  assert.equal(rows.find((row) => row.id === 's1')?.token, 'secret-token-xyz');
  await mcp.updateServer('personal', 's1', { token: null });
  assert.equal(rows.find((row) => row.id === 's1')?.token, null);
  assert.equal((await mcp.listServers('personal')).find((item) => item.id === 's1')?.hasToken, false);
  await mcp.updateServer('personal', 's1', { token: 'new-token' });
  assert.equal(rows.find((row) => row.id === 's1')?.token, 'new-token');

  // 删除：不存在/他空间 404；成功移除
  await assert.rejects(mcp.deleteServer('personal', 'missing'), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 404;
  });
  await assert.rejects(mcp.deleteServer('other', 's1'), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 404;
  });
  await mcp.deleteServer('personal', created.id);
  assert.equal(rows.some((row) => row.name === 'notes'), false);
});

test('probeServer：实时探测返回命名空间工具；不可达映射 502 且日志与响应不含令牌', async () => {
  const fake = await startFakeMcpServer();
  try {
    const rows: FakeMcpServerRow[] = [serverRow({ id: 's1', url: fake.url, name: 'docs' })];
    const { mcp } = service(rows);
    const probe = await mcp.probeServer('personal', 's1');
    assert.equal(probe.server.hasToken, true);
    assert.deepEqual(
      probe.tools.map((tool) => ({ name: tool.name, remoteName: tool.remoteName, kind: tool.kind })),
      [
        { name: 'mcp__docs__search', remoteName: 'search', kind: 'write' },
        { name: 'mcp__docs__echo', remoteName: 'echo', kind: 'write' },
      ],
    );
    assert.equal(probe.tools[1].description, '外部 MCP 工具');
    assert.equal(JSON.stringify(probe).includes('secret-token-xyz'), false);

    // 他空间/不存在 404
    await assert.rejects(mcp.probeServer('other', 's1'), (error: unknown) => {
      return (error as { getStatus?: () => number }).getStatus?.() === 404;
    });

    // 不可达：502 UPSTREAM_ERROR，日志不含令牌
    const unreachable = service([serverRow({ id: 's2', url: 'http://127.0.0.1:1/mcp' })]);
    const originalError = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args.map((item) => String(item)).join(' '));
    };
    try {
      await assert.rejects(unreachable.mcp.probeServer('personal', 's2'), (error: unknown) => {
        const http = error as { getStatus?: () => number; getResponse?: () => unknown };
        assert.equal(http.getStatus?.(), 502);
        assert.deepEqual(http.getResponse?.(), { code: 'UPSTREAM_ERROR', message: '外部服务调用失败' });
        return true;
      });
      assert.ok(logged.some((line) => line.includes('MCP 工具发现失败 docs')));
      assert.equal(logged.some((line) => line.includes('secret-token-xyz')), false);
    } finally {
      console.error = originalError;
    }
  } finally {
    await fake.close();
  }
});

test('resolveMcpTools：MCP_ENABLED=false 不请求；跳过禁用与失败服务；结果缓存 60 秒并在变更后失效', async () => {
  const good = await startFakeMcpServer();
  try {
    const rows: FakeMcpServerRow[] = [
      serverRow({ id: 'good', name: 'docs', url: good.url }),
      serverRow({ id: 'off', name: 'off', url: 'http://127.0.0.1:1/mcp', enabled: false }),
      serverRow({ id: 'bad', name: 'bad', url: 'http://127.0.0.1:1/mcp' }),
    ];
    const originalError = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args.map((item) => String(item)).join(' '));
    };
    try {
      const { mcp } = service(rows);
      const tools = await mcp.resolveMcpTools('personal');
      assert.deepEqual(tools.map((tool) => tool.name), ['mcp__docs__search', 'mcp__docs__echo']);
      assert.equal(good.state.initializeCount, 1);
      // 失败服务只跳过并记日志（不含令牌）
      assert.ok(logged.some((line) => line.includes('MCP 工具发现失败 bad')));
      assert.equal(logged.some((line) => line.includes('secret-token-xyz')), false);

      // 命中缓存：不再次握手
      await mcp.resolveMcpTools('personal');
      assert.equal(good.state.initializeCount, 1);

      // 更新服务后缓存失效，重新发现
      await mcp.updateServer('personal', 'good', { url: good.url });
      await mcp.resolveMcpTools('personal');
      assert.equal(good.state.initializeCount, 2);
    } finally {
      console.error = originalError;
    }

    // MCP_ENABLED=false：不请求、返回空
    const disabledFake = await startFakeMcpServer();
    try {
      const { mcp } = service([serverRow({ id: 'g2', name: 'docs', url: disabledFake.url })], { MCP_ENABLED: 'false' });
      assert.deepEqual(await mcp.resolveMcpTools('personal'), []);
      assert.equal(disabledFake.state.initializeCount, 0);
    } finally {
      await disabledFake.close();
    }
  } finally {
    await good.close();
  }
});

test('callTool：调用启用服务；服务不存在或禁用抛 unavailable；中止抛 ChatAbortedError', async () => {
  const fake = await startFakeMcpServer();
  try {
    const rows: FakeMcpServerRow[] = [
      serverRow({ id: 's1', name: 'docs', url: fake.url }),
      serverRow({ id: 's2', name: 'off', url: fake.url, enabled: false }),
    ];
    const { mcp } = service(rows);
    const result = await mcp.callTool('personal', 'docs', 'search', { q: '咖啡' });
    assert.deepEqual(result, { ok: true, text: '远程结果' });
    assert.deepEqual(fake.state.calls[0], { name: 'search', arguments: { q: '咖啡' } });

    await assert.rejects(mcp.callTool('personal', 'missing', 'search', {}), (error: unknown) => {
      return error instanceof McpClientError && error.kind === 'unavailable';
    });
    await assert.rejects(mcp.callTool('personal', 'off', 'search', {}), (error: unknown) => {
      return error instanceof McpClientError && error.kind === 'unavailable';
    });
    await assert.rejects(mcp.callTool('other', 'docs', 'search', {}), (error: unknown) => {
      return error instanceof McpClientError && error.kind === 'unavailable';
    });

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(mcp.callTool('personal', 'docs', 'search', {}, controller.signal), (error: unknown) => {
      return error instanceof Error && error.name === 'ChatAbortedError';
    });
  } finally {
    await fake.close();
  }
});
