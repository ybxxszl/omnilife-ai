import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { parseKnowledgePage } from '../../src/memory/memory-io';
import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp } from './helpers';

interface UpstreamRequest {
  body: { model?: string; messages?: { role: string; content: string }[]; stream?: boolean } | null;
}

async function startFakeUpstream(): Promise<{
  baseUrl: string;
  requests: UpstreamRequest[];
  close(): Promise<void>;
}> {
  const requests: UpstreamRequest[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body: UpstreamRequest['body'] = null;
      try {
        body = raw ? (JSON.parse(raw) as UpstreamRequest['body']) : null;
      } catch {
        body = null;
      }
      requests.push({ body });
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '好的' } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const EMPTY_MODEL_ENV: Record<string, string> = {
  MODEL_BASE_URL: '',
  MODEL_API_KEY: '',
  MODEL_NAME: '',
  MODEL_FALLBACK_BASE_URL: '',
  MODEL_FALLBACK_API_KEY: '',
  MODEL_FALLBACK_NAME: '',
};

interface KnowledgePageLike {
  id: string;
  pageType: string;
  title: string;
  tags: string[];
  status: string;
  body: string;
  sourceIds: string[];
  sourceKey: string | null;
  createdAt: string;
  updatedAt: string;
}

async function expectError(res: Response, status: number, code: string): Promise<void> {
  assert.equal(res.status, status);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, code);
}

test('场景 1（知识库 API）：鉴权、创建校验、列表过滤与搜索、更新删除、空间隔离', async () => {
  await resetDatabase();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    let res = await request(ctx, 'GET', '/memory/knowledge-pages');
    assert.equal(res.status, 401);

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    // 他空间数据：列表、更新、删除均不可见
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherPage = await ctx.prisma.knowledgePage.create({
      data: { workspaceId: 'other', pageType: 'concept', title: '别人的页面', body: '其他空间内容' },
    });

    // 创建：默认状态 active、标签与来源去重、空白规范化
    res = await request(ctx, 'POST', '/memory/knowledge-pages', {
      cookie,
      body: {
        pageType: 'concept',
        title: '  咖啡偏好  ',
        body: '  用户喜欢美式咖啡  ',
        tags: [' 生活 ', '生活'],
        sourceIds: ['source.a', ' source.a '],
      },
    });
    assert.equal(res.status, 201);
    const first = ((await res.json()) as { page: KnowledgePageLike }).page;
    assert.equal(first.pageType, 'concept');
    assert.equal(first.title, '咖啡偏好');
    assert.equal(first.body, '用户喜欢美式咖啡');
    assert.deepEqual(first.tags, ['生活']);
    assert.equal(first.status, 'active');
    assert.deepEqual(first.sourceIds, ['source.a']);
    assert.equal(first.sourceKey, null);
    assert.ok(!Number.isNaN(Date.parse(first.createdAt)));
    assert.ok(!Number.isNaN(Date.parse(first.updatedAt)));

    res = await request(ctx, 'POST', '/memory/knowledge-pages', {
      cookie,
      body: {
        pageType: 'entity',
        title: '代码助手',
        body: '实体正文',
        tags: ['资料'],
        status: 'draft',
        sourceIds: ['source.openclaw'],
        sourceKey: 'manual:entity:coder',
      },
    });
    assert.equal(res.status, 201);
    const second = ((await res.json()) as { page: KnowledgePageLike }).page;
    assert.equal(second.status, 'draft');
    assert.equal(second.sourceKey, 'manual:entity:coder');

    // sourceKey 同空间唯一：重复按参数不合法处理
    res = await request(ctx, 'POST', '/memory/knowledge-pages', {
      cookie,
      body: { pageType: 'entity', title: '重复键', body: '正文', sourceKey: 'manual:entity:coder' },
    });
    await expectError(res, 400, 'VALIDATION_ERROR');

    // 非法入参统一 400 VALIDATION_ERROR
    const invalidBodies: unknown[] = [
      { title: '缺类型', body: '正文' },
      { pageType: 'note', title: '类型非法', body: '正文' },
      { pageType: 1, title: '类型非字符串', body: '正文' },
      { pageType: 'concept', title: '   ', body: '正文' },
      { pageType: 'concept', title: 'a'.repeat(201), body: '正文' },
      { pageType: 'concept', title: '含\u0007控制', body: '正文' },
      { pageType: 'concept', title: '缺正文' },
      { pageType: 'concept', title: '空正文', body: '   ' },
      { pageType: 'concept', title: '正文过长', body: 'a'.repeat(500001) },
      { pageType: 'concept', title: '正文控制字符', body: '含\u0000字符' },
      { pageType: 'concept', title: '标签非数组', body: '正文', tags: '生活' },
      { pageType: 'concept', title: '标签过长', body: '正文', tags: ['a'.repeat(33)] },
      { pageType: 'concept', title: '标签控制字符', body: '正文', tags: ['含\u0007'] },
      { pageType: 'concept', title: '标签过多', body: '正文', tags: Array.from({ length: 33 }, (_, i) => `t${i}`) },
      { pageType: 'concept', title: '状态非法', body: '正文', status: 'deleted' },
      { pageType: 'concept', title: '来源非数组', body: '正文', sourceIds: 'source.a' },
      { pageType: 'concept', title: '来源过长', body: '正文', sourceIds: ['a'.repeat(201)] },
      { pageType: 'concept', title: '来源过多', body: '正文', sourceIds: Array.from({ length: 101 }, (_, i) => `s${i}`) },
      { pageType: 'concept', title: '来源键过长', body: '正文', sourceKey: 'a'.repeat(201) },
    ];
    for (const body of invalidBodies) {
      res = await request(ctx, 'POST', '/memory/knowledge-pages', { cookie, body });
      await expectError(res, 400, 'VALIDATION_ERROR');
    }

    // 非法 Origin 的写请求 403
    res = await request(ctx, 'POST', '/memory/knowledge-pages', {
      cookie,
      origin: 'http://evil.example',
      body: { pageType: 'concept', title: '跨站', body: '正文' },
    });
    await expectError(res, 403, 'FORBIDDEN_ORIGIN');

    // 更新部分字段：未传字段保持，更新时间变化后列表排在最前
    res = await request(ctx, 'PATCH', `/memory/knowledge-pages/${first.id}`, {
      cookie,
      body: { title: '咖啡偏好（更新）', tags: ['生活', '笔记'], status: 'archived', sourceIds: ['source.b'] },
    });
    assert.equal(res.status, 200);
    const updated = ((await res.json()) as { page: KnowledgePageLike }).page;
    assert.equal(updated.title, '咖啡偏好（更新）');
    assert.equal(updated.body, '用户喜欢美式咖啡');
    assert.deepEqual(updated.tags, ['生活', '笔记']);
    assert.equal(updated.status, 'archived');
    assert.deepEqual(updated.sourceIds, ['source.b']);
    assert.equal(updated.sourceKey, null);

    res = await request(ctx, 'GET', '/memory/knowledge-pages', { cookie });
    assert.equal(res.status, 200);
    const allPages = ((await res.json()) as { pages: KnowledgePageLike[] }).pages;
    assert.deepEqual(allPages.map((page) => page.id), [first.id, second.id]);
    assert.equal(allPages.some((page) => page.id === otherPage.id), false, '列表不得包含他空间页面');

    // 过滤：类型 / 状态 / 关键词（标题、正文、标签）
    const listWith = async (query: string): Promise<KnowledgePageLike[]> => {
      const r = await request(ctx, 'GET', `/memory/knowledge-pages?${query}`, { cookie });
      assert.equal(r.status, 200);
      return ((await r.json()) as { pages: KnowledgePageLike[] }).pages;
    };
    assert.deepEqual((await listWith('pageType=entity')).map((page) => page.id), [second.id]);
    assert.deepEqual((await listWith('status=archived')).map((page) => page.id), [first.id]);
    assert.deepEqual((await listWith(`q=${encodeURIComponent('美式')}`)).map((page) => page.id), [first.id]);
    assert.deepEqual((await listWith(`q=${encodeURIComponent('代码')}`)).map((page) => page.id), [second.id]);
    assert.deepEqual((await listWith(`q=${encodeURIComponent('资料')}`)).map((page) => page.id), [second.id]);
    assert.equal((await listWith('q=')).length, 2);

    // 过滤参数与更新参数非法 400；不存在或他空间 404
    for (const query of ['pageType=note', 'status=deleted', `q=${encodeURIComponent('a'.repeat(101))}`]) {
      res = await request(ctx, 'GET', `/memory/knowledge-pages?${query}`, { cookie });
      await expectError(res, 400, 'VALIDATION_ERROR');
    }
    for (const body of [{}, { pageType: 'note' }, { title: '' }, { body: '' }, { tags: 'x' }, { status: 'bad' }, { sourceIds: 'x' }]) {
      res = await request(ctx, 'PATCH', `/memory/knowledge-pages/${first.id}`, { cookie, body });
      await expectError(res, 400, 'VALIDATION_ERROR');
    }
    res = await request(ctx, 'PATCH', '/memory/knowledge-pages/00000000-0000-0000-0000-000000000000', {
      cookie,
      body: { title: '不存在' },
    });
    await expectError(res, 404, 'NOT_FOUND');
    res = await request(ctx, 'PATCH', `/memory/knowledge-pages/${otherPage.id}`, { cookie, body: { title: '越权' } });
    await expectError(res, 404, 'NOT_FOUND');
    res = await request(ctx, 'DELETE', `/memory/knowledge-pages/${otherPage.id}`, { cookie });
    await expectError(res, 404, 'NOT_FOUND');

    // 删除：204，再删 404；他空间页面保持原样
    res = await request(ctx, 'DELETE', `/memory/knowledge-pages/${first.id}`, { cookie });
    assert.equal(res.status, 204);
    res = await request(ctx, 'DELETE', `/memory/knowledge-pages/${first.id}`, { cookie });
    await expectError(res, 404, 'NOT_FOUND');
    const remaining = await ctx.prisma.knowledgePage.findMany({ where: { workspaceId: 'personal' } });
    assert.deepEqual(remaining.map((page) => page.id), [second.id]);
    const untouched = await ctx.prisma.knowledgePage.findUniqueOrThrow({ where: { id: otherPage.id } });
    assert.equal(untouched.title, '别人的页面');
  } finally {
    await ctx.close();
  }
});

test('场景 2（与记忆链路衔接）：经 API 创建的知识页进入导出重建与对话检索注入；草稿不注入', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({
    MODEL_BASE_URL: upstream.baseUrl,
    MODEL_API_KEY: 'sk-knowledge-test-secret',
    MODEL_NAME: 'knowledge-test-model',
    MODEL_FALLBACK_BASE_URL: '',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: '',
  });
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });

    let res = await request(ctx, 'POST', '/memory/knowledge-pages', {
      cookie,
      body: {
        pageType: 'concept',
        title: '咖啡因耐受',
        body: '用户每天下午两点后不喝咖啡',
        tags: ['健康'],
        sourceIds: ['source.sleep'],
      },
    });
    assert.equal(res.status, 201);
    res = await request(ctx, 'POST', '/memory/knowledge-pages', {
      cookie,
      body: { pageType: 'concept', title: '隐藏草稿', body: '草稿状态不应注入对话', status: 'draft' },
    });
    assert.equal(res.status, 201);

    // 导出：API 创建的知识页重建为 wiki/shared/concepts/<标题>.md，frontmatter 可再次解析
    res = await request(ctx, 'GET', '/memory/export', { cookie });
    assert.equal(res.status, 200);
    const exported = (await res.json()) as {
      summary: { knowledgePages: number; files: number };
      files: { path: string; content: string; bytes: number }[];
    };
    assert.equal(exported.summary.knowledgePages, 2);
    const file = exported.files.find((item) => item.path.startsWith('wiki/shared/concepts/') && item.path.includes('咖啡因耐受'));
    assert.ok(file, '导出应包含新建的知识页');
    assert.equal(file.bytes, Buffer.byteLength(file.content, 'utf8'));
    const parsed = parseKnowledgePage(file.path, file.content);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.page.pageType, 'concept');
      assert.equal(parsed.page.title, '咖啡因耐受');
      assert.deepEqual(parsed.page.tags, ['健康']);
      assert.equal(parsed.page.status, 'active');
      assert.deepEqual(parsed.page.sourceIds, ['source.sleep']);
      assert.ok(parsed.page.body.includes('用户每天下午两点后不喝咖啡'));
    }

    // 对话注入：命中的 active 知识页进入系统上下文并带来源标注；草稿不注入
    const send = async (content: string): Promise<{ role: string; content: string }[]> => {
      const created = await request(ctx, 'POST', '/conversations', { cookie, body: { agentId: main.id } });
      const conversation = ((await created.json()) as { conversation: { id: string } }).conversation;
      const sent = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body: { content } });
      assert.equal(sent.status, 200);
      await sent.text();
      const last = upstream.requests.at(-1);
      assert.ok(last?.body?.messages);
      return last.body.messages;
    };

    const messages = await send('咖啡因耐受怎么样');
    const system = messages[0]?.content ?? '';
    assert.equal(messages[0]?.role, 'system');
    assert.ok(system.includes('[知识库 · concept · 咖啡因耐受] 用户每天下午两点后不喝咖啡'));
    assert.equal(system.includes('草稿状态不应注入对话'), false);
    assert.equal(system.includes('sk-knowledge-test-secret'), false);
    assert.equal(system.includes(upstream.baseUrl), false);

    const draftMessages = await send('隐藏草稿');
    const draftSystem = draftMessages[0]?.content ?? '';
    assert.equal(draftSystem.includes('隐藏草稿'), false, 'draft 状态的知识页不应注入上下文');
  } finally {
    await ctx.close();
    await upstream.close();
  }
});
