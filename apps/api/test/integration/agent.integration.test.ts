import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { ensureAgentsInitialized } from '../../src/agents/agent-init';
import { AGENT_SEEDS, DEFAULT_USER_PROFILE } from '../../src/agents/agent-seed';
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

test('场景 1（种子与幂等）：启动后 7 个助手、main 默认、画像存在；重复启动不重复创建不覆盖修改；空人格占位被补齐', async () => {
  await resetDatabase();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    const agents = await ctx.prisma.agent.findMany({ where: { workspaceId: 'personal' }, orderBy: { sortOrder: 'asc' } });
    assert.deepEqual(
      agents.map((agent) => agent.slug),
      ['main', 'coder', 'listener', 'lifer', 'worker', 'lover', 'seer'],
    );
    assert.equal(agents.filter((agent) => agent.isDefault).length, 1);
    assert.equal(agents.find((agent) => agent.isDefault)?.slug, 'main');
    assert.deepEqual(
      agents.map((agent) => ({ name: agent.name, emoji: agent.emoji })),
      AGENT_SEEDS.map((seed) => ({ name: seed.name, emoji: seed.emoji })),
    );
    assert.equal(agents.every((agent) => agent.enabled), true);
    assert.equal(agents.every((agent) => agent.identity.length > 0 && agent.soul.length > 0 && agent.rules.length > 0), true);
    assert.equal(agents.every((agent) => agent.workspaceId === 'personal'), true);

    const profile = await ctx.prisma.userProfile.findUnique({ where: { workspaceId: 'personal' } });
    assert.equal(profile?.content, DEFAULT_USER_PROFILE);

    // 重复初始化：不重复创建、不覆盖用户修改
    await ctx.prisma.agent.update({ where: { id: agents[0].id }, data: { name: '我改过的名字' } });
    await ctx.prisma.userProfile.update({ where: { workspaceId: 'personal' }, data: { content: '我改过的画像' } });
    const again = await ensureAgentsInitialized(ctx.prisma);
    assert.deepEqual(again, { created: 0, updated: 0 });
    assert.equal(await ctx.prisma.agent.count(), 7);
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    assert.equal(main.name, '我改过的名字');
    assert.equal((await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'personal' } })).content, '我改过的画像');

    // 升级迁移插入的空人格 main 占位会被种子补齐（不新建重复行）
    await ctx.prisma.agent.update({
      where: { id: main.id },
      data: { theme: '', identity: '', soul: '', rules: '', isDefault: true, sortOrder: 0 },
    });
    const filled = await ensureAgentsInitialized(ctx.prisma, 'personal');
    assert.deepEqual(filled, { created: 0, updated: 1 });
    const restored = await ctx.prisma.agent.findUniqueOrThrow({ where: { id: main.id } });
    const mainSeed = AGENT_SEEDS.find((seed) => seed.slug === 'main');
    assert.ok(mainSeed);
    assert.equal(restored.identity, mainSeed.identity);
    assert.equal(restored.soul, mainSeed.soul);
    assert.equal(restored.rules, mainSeed.rules);
    assert.equal(await ctx.prisma.agent.count(), 7);
  } finally {
    await ctx.close();
  }
});

test('场景 2（助手列表接口）：未登录 401；登录返回启用助手且不含人格正文；停用与跨空间不返回', async () => {
  await resetDatabase();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    let res = await request(ctx, 'GET', '/agents');
    assert.equal(res.status, 401);

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    res = await request(ctx, 'GET', '/agents', { cookie });
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    const body = JSON.parse(bodyText) as {
      agents: { id: string; slug: string; name: string; emoji: string; theme: string; isDefault: boolean }[];
    };
    assert.equal(body.agents.length, 7);
    assert.equal(body.agents[0]?.slug, 'main');
    assert.equal(body.agents[0]?.isDefault, true);
    assert.deepEqual(Object.keys(body.agents[0] ?? {}).sort(), ['emoji', 'id', 'isDefault', 'name', 'slug', 'theme']);
    // 人格正文不出现在接口响应
    assert.equal(bodyText.includes('核心准则'), false);
    assert.equal(bodyText.includes('系统提示词'), false);

    // 停用助手不出现在列表；历史会话仍可读
    const coder = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'coder' } });
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: { agentId: coder.id } });
    const coderConversation = ((await created.json()) as { conversation: { id: string } }).conversation;
    await ctx.prisma.agent.update({ where: { id: coder.id }, data: { enabled: false } });
    res = await request(ctx, 'GET', '/agents', { cookie });
    const afterDisable = (await res.json()) as { agents: { slug: string }[] };
    assert.equal(afterDisable.agents.length, 6);
    assert.equal(afterDisable.agents.some((agent) => agent.slug === 'coder'), false);
    res = await request(ctx, 'GET', `/conversations/${coderConversation.id}`, { cookie });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { conversation: { agent: { slug: string } } }).conversation.agent.slug, 'coder');

    // 他空间助手不出现在当前空间列表
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    await ctx.prisma.agent.create({
      data: { workspaceId: 'other', slug: 'main', name: '别人的助手', emoji: '🤖', theme: '别处', isDefault: true, sortOrder: 0 },
    });
    res = await request(ctx, 'GET', '/agents', { cookie });
    const otherList = (await res.json()) as { agents: { name: string }[] };
    assert.equal(otherList.agents.length, 6);
    assert.equal(otherList.agents.some((agent) => agent.name === '别人的助手'), false);
  } finally {
    await ctx.close();
  }
});

test('场景 3（会话归属）：默认 main、指定助手、非法/停用/他空间 400、列表过滤与归属字段、跨空间隔离', async () => {
  await resetDatabase();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const agents = await ctx.prisma.agent.findMany({ where: { workspaceId: 'personal' }, orderBy: { sortOrder: 'asc' } });
    const main = agents.find((agent) => agent.slug === 'main');
    const coder = agents.find((agent) => agent.slug === 'coder');
    assert.ok(main && coder);

    // 缺省归默认助手 main
    let res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    assert.equal(res.status, 201);
    const first = ((await res.json()) as {
      conversation: { id: string; agentId: string; agent: { id: string; slug: string; name: string; emoji: string } };
    }).conversation;
    assert.equal(first.agentId, main.id);
    assert.deepEqual(first.agent, { id: main.id, slug: 'main', name: '豆沙包', emoji: '🥟' });

    // 指定 coder
    res = await request(ctx, 'POST', '/conversations', { cookie, body: { agentId: coder.id, title: '写点代码' } });
    assert.equal(res.status, 201);
    const second = ((await res.json()) as {
      conversation: { id: string; title: string; agentId: string; agent: { slug: string; name: string } };
    }).conversation;
    assert.equal(second.agentId, coder.id);
    assert.equal(second.agent.slug, 'coder');
    assert.equal(second.agent.name, '代码助手');
    assert.equal(second.title, '写点代码');

    // 非法 agentId：不存在、空串、空白、非字符串、null → 400
    for (const body of [
      { agentId: 'not-exist' },
      { agentId: '' },
      { agentId: '   ' },
      { agentId: 123 },
      { agentId: null },
      { agentId: 'a'.repeat(101) },
    ]) {
      res = await request(ctx, 'POST', '/conversations', { cookie, body });
      assert.equal(res.status, 400, `应返回 400：${JSON.stringify(body)}`);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }

    // 停用助手不可用于新建会话
    const listener = agents.find((agent) => agent.slug === 'listener');
    assert.ok(listener);
    await ctx.prisma.agent.update({ where: { id: listener.id }, data: { enabled: false } });
    res = await request(ctx, 'POST', '/conversations', { cookie, body: { agentId: listener.id } });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');

    // 他空间助手不可用于当前空间新建会话
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherAgent = await ctx.prisma.agent.create({
      data: { workspaceId: 'other', slug: 'main', name: '别人的助手', emoji: '🤖', theme: '别处', isDefault: true, sortOrder: 0 },
    });
    res = await request(ctx, 'POST', '/conversations', { cookie, body: { agentId: otherAgent.id } });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');

    // 列表带归属字段且支持 agentId 过滤
    res = await request(ctx, 'GET', '/conversations', { cookie });
    const list = ((await res.json()) as {
      conversations: { id: string; agentId: string; agent: { slug: string; emoji: string } }[];
    }).conversations;
    assert.deepEqual(list.map((item) => item.id), [second.id, first.id]);
    assert.equal(list.every((item) => typeof item.agent?.slug === 'string' && typeof item.agent?.emoji === 'string'), true);

    res = await request(ctx, 'GET', `/conversations?agentId=${encodeURIComponent(coder.id)}`, { cookie });
    assert.equal(res.status, 200);
    const coderList = ((await res.json()) as { conversations: { id: string }[] }).conversations;
    assert.deepEqual(coderList.map((item) => item.id), [second.id]);

    res = await request(ctx, 'GET', `/conversations?agentId=${encodeURIComponent(main.id)}`, { cookie });
    const mainList = ((await res.json()) as { conversations: { id: string }[] }).conversations;
    assert.deepEqual(mainList.map((item) => item.id), [first.id]);

    res = await request(ctx, 'GET', '/conversations?agentId=', { cookie });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');

    // 详情与重命名保留归属字段
    res = await request(ctx, 'GET', `/conversations/${second.id}`, { cookie });
    assert.equal(res.status, 200);
    const detail = (await res.json()) as { conversation: { agentId: string; agent: { slug: string } }; messages: unknown[] };
    assert.equal(detail.conversation.agentId, coder.id);
    assert.equal(detail.conversation.agent.slug, 'coder');
    assert.deepEqual(detail.messages, []);

    res = await request(ctx, 'PATCH', `/conversations/${second.id}`, { cookie, body: { title: '改个名' } });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { conversation: { agent: { slug: string } } }).conversation.agent.slug, 'coder');

    // 他空间会话不可见、不可读（404）
    const otherConversation = await ctx.prisma.conversation.create({
      data: { workspaceId: 'other', agentId: otherAgent.id, title: '别人的秘密会话' },
    });
    res = await request(ctx, 'GET', '/conversations', { cookie });
    const afterOther = ((await res.json()) as { conversations: { id: string }[] }).conversations;
    assert.deepEqual(afterOther.map((item) => item.id), [second.id, first.id]);
    res = await request(ctx, 'GET', `/conversations/${otherConversation.id}`, { cookie });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { code: string }).code, 'NOT_FOUND');
  } finally {
    await ctx.close();
  }
});

test('场景 4（上下文装配）：不同助手的系统消息人格不同，画像与规则注入，历史消息在系统消息之后', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({
    MODEL_BASE_URL: upstream.baseUrl,
    MODEL_API_KEY: 'sk-agent-test-secret',
    MODEL_NAME: 'agent-test-model',
    MODEL_FALLBACK_BASE_URL: '',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: '',
  });
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const agents = await ctx.prisma.agent.findMany({ where: { workspaceId: 'personal' } });
    const main = agents.find((agent) => agent.slug === 'main');
    const coder = agents.find((agent) => agent.slug === 'coder');
    assert.ok(main && coder);

    const createAndSend = async (agentId: string, content: string): Promise<{ role: string; content: string }[]> => {
      const created = await request(ctx, 'POST', '/conversations', { cookie, body: { agentId } });
      const conversation = ((await created.json()) as { conversation: { id: string } }).conversation;
      const sent = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, { cookie, body: { content } });
      assert.equal(sent.status, 200);
      await sent.text();
      const last = upstream.requests.at(-1);
      assert.ok(last?.body?.messages);
      return last.body.messages;
    };

    const coderMessages = await createAndSend(coder.id, '帮我看看这段代码');
    assert.equal(coderMessages[0]?.role, 'system');
    const coderSystem = coderMessages[0]?.content ?? '';
    assert.ok(coderSystem.includes('# 当前助手：代码助手 💻'));
    assert.ok(coderSystem.includes('你的定位是「代码助手」'));
    assert.ok(coderSystem.includes('# 用户画像'));
    assert.ok(coderSystem.includes('一不小心睡着了'));
    assert.ok(coderSystem.includes('# 助手规则'));
    assert.equal(coderSystem.includes('豆沙包'), false);
    assert.equal(coderSystem.includes('sk-agent-test-secret'), false);
    assert.equal(coderSystem.includes(upstream.baseUrl), false);
    assert.deepEqual(coderMessages.slice(1), [{ role: 'user', content: '帮我看看这段代码' }]);

    const mainMessages = await createAndSend(main.id, '你好');
    const mainSystem = mainMessages[0]?.content ?? '';
    assert.equal(mainMessages[0]?.role, 'system');
    assert.ok(mainSystem.includes('# 当前助手：豆沙包 🥟'));
    assert.equal(mainSystem.includes('代码助手'), false);
    assert.notEqual(mainSystem, coderSystem);
    assert.deepEqual(mainMessages.slice(1), [{ role: 'user', content: '你好' }]);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 5（管理 API）：含停用助手列表、详情、创建、部分更新与不可改字段、默认助手不可停用、隔离与 Origin', async () => {
  await resetDatabase();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    // 未登录 401
    for (const [method, endpoint] of [
      ['GET', '/agents/manage'],
      ['POST', '/agents'],
      ['GET', '/agents/any'],
      ['PATCH', '/agents/any'],
    ] as const) {
      const res = await request(ctx, method, endpoint, method === 'GET' ? {} : { body: {} });
      assert.equal(res.status, 401, `${method} ${endpoint}`);
    }

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    // 管理列表：含停用助手、不含人格正文、含摘要字段
    let res = await request(ctx, 'GET', '/agents/manage', { cookie });
    assert.equal(res.status, 200);
    const manageText = await res.text();
    const manageBody = JSON.parse(manageText) as {
      agents: {
        id: string;
        slug: string;
        name: string;
        emoji: string;
        theme: string;
        isDefault: boolean;
        enabled: boolean;
        sortOrder: number;
        identityLength: number;
        soulLength: number;
        rulesLength: number;
        updatedAt: string;
      }[];
    };
    assert.deepEqual(
      manageBody.agents.map((agent) => agent.slug),
      ['main', 'coder', 'listener', 'lifer', 'worker', 'lover', 'seer'],
    );
    assert.equal(manageBody.agents.every((agent) => agent.enabled), true);
    assert.equal(manageBody.agents[0]?.isDefault, true);
    assert.equal(manageBody.agents[0]?.identityLength > 0, true);
    assert.equal(manageBody.agents[0]?.soulLength > 0, true);
    assert.equal(manageBody.agents[0]?.rulesLength > 0, true);
    assert.equal(manageText.includes('核心准则'), false);
    assert.equal(manageText.includes('你的定位是'), false);

    const main = manageBody.agents[0];
    assert.ok(main);

    // 详情含人格三段；不存在 404
    res = await request(ctx, 'GET', `/agents/${main.id}`, { cookie });
    assert.equal(res.status, 200);
    const mainDetail = (await res.json()) as { agent: { identity: string; soul: string; rules: string; slug: string } };
    assert.equal(mainDetail.agent.slug, 'main');
    assert.ok(mainDetail.agent.identity.includes('豆沙包'));
    assert.ok(mainDetail.agent.soul.includes('核心准则'));
    assert.ok(mainDetail.agent.rules.length > 0);
    res = await request(ctx, 'GET', '/agents/not-exist', { cookie });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { code: string }).code, 'NOT_FOUND');

    // 非法 Origin 403
    res = await request(ctx, 'POST', '/agents', {
      cookie,
      origin: 'http://evil.example',
      body: { slug: 'helper', name: '小助手', emoji: '🧭', theme: '帮忙整理资料' },
    });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code: string }).code, 'FORBIDDEN_ORIGIN');

    // 创建校验：非法入参统一 400
    for (const body of [
      {},
      { slug: 'Bad', name: '小助手', emoji: '🧭', theme: '主题' },
      { slug: 'helper', name: '', emoji: '🧭', theme: '主题' },
      { slug: 'helper', name: '小助手', emoji: '🧭' },
      { slug: 'helper', name: '小助手', emoji: '🧭', theme: '主题', isDefault: true },
      { slug: 'helper', name: '小助手', emoji: '🧭', theme: '主题', unknown: 1 },
      { slug: 'helper', name: '小助手', emoji: '🧭', theme: '主题', sortOrder: 1001 },
    ]) {
      res = await request(ctx, 'POST', '/agents', { cookie, body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }

    // 创建自定义助手：201、非默认、enabled 默认 true、sortOrder 递增
    res = await request(ctx, 'POST', '/agents', {
      cookie,
      body: {
        slug: 'helper',
        name: '小助手',
        emoji: '🧭',
        theme: '帮忙整理资料',
        identity: '你负责整理资料。',
        soul: '安静、利落。',
        rules: '只整理，不编造。',
      },
    });
    assert.equal(res.status, 201);
    const created = (await res.json()) as {
      agent: {
        id: string;
        slug: string;
        name: string;
        emoji: string;
        theme: string;
        isDefault: boolean;
        enabled: boolean;
        sortOrder: number;
        identity: string;
        soul: string;
        rules: string;
      };
    };
    assert.equal(created.agent.slug, 'helper');
    assert.equal(created.agent.isDefault, false);
    assert.equal(created.agent.enabled, true);
    assert.equal(created.agent.sortOrder, 7);
    assert.equal(created.agent.identity, '你负责整理资料。');
    const helperId = created.agent.id;

    // 同空间 slug 重复 400
    res = await request(ctx, 'POST', '/agents', {
      cookie,
      body: { slug: 'helper', name: '另一个', emoji: '🧭', theme: '主题' },
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');

    // 新助手出现在启用列表与管理列表
    res = await request(ctx, 'GET', '/agents', { cookie });
    assert.equal(((await res.json()) as { agents: { slug: string }[] }).agents.length, 8);
    res = await request(ctx, 'GET', '/agents/manage', { cookie });
    assert.equal(((await res.json()) as { agents: { slug: string }[] }).agents.length, 8);

    // 部分更新：改名称/人格/停用；停用后不在启用列表但仍在管理列表，历史可读
    res = await request(ctx, 'PATCH', `/agents/${helperId}`, {
      cookie,
      body: { name: '资料小助手', identity: '新的定位', enabled: false },
    });
    assert.equal(res.status, 200);
    const updated = (await res.json()) as { agent: { name: string; identity: string; enabled: boolean } };
    assert.equal(updated.agent.name, '资料小助手');
    assert.equal(updated.agent.identity, '新的定位');
    assert.equal(updated.agent.enabled, false);
    res = await request(ctx, 'GET', '/agents', { cookie });
    const enabledList = (await res.json()) as { agents: { slug: string }[] };
    assert.equal(enabledList.agents.length, 7);
    assert.equal(enabledList.agents.some((agent) => agent.slug === 'helper'), false);
    res = await request(ctx, 'GET', '/agents/manage', { cookie });
    const manageAfter = (await res.json()) as { agents: { slug: string; enabled: boolean }[] };
    const helperRow = manageAfter.agents.find((agent) => agent.slug === 'helper');
    assert.equal(helperRow?.enabled, false);
    res = await request(ctx, 'GET', `/agents/${helperId}`, { cookie });
    assert.equal(((await res.json()) as { agent: { name: string } }).agent.name, '资料小助手');

    // 重新启用后回到启用列表
    res = await request(ctx, 'PATCH', `/agents/${helperId}`, { cookie, body: { enabled: true } });
    assert.equal(res.status, 200);
    res = await request(ctx, 'GET', '/agents', { cookie });
    assert.equal(((await res.json()) as { agents: { slug: string }[] }).agents.length, 8);

    // 默认助手不可停用；空体、不可改字段、非法入参 400
    res = await request(ctx, 'PATCH', `/agents/${main.id}`, { cookie, body: { enabled: false } });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    for (const body of [{}, { slug: 'renamed' }, { isDefault: true }, { toolPolicy: { allow: null, deny: [] } }, { name: '' }]) {
      res = await request(ctx, 'PATCH', `/agents/${helperId}`, { cookie, body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }
    // 默认助手仍可改名称与人格
    res = await request(ctx, 'PATCH', `/agents/${main.id}`, { cookie, body: { name: '豆沙包' } });
    assert.equal(res.status, 200);

    // 不存在或他空间 404
    res = await request(ctx, 'PATCH', '/agents/not-exist', { cookie, body: { name: 'x' } });
    assert.equal(res.status, 404);
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherAgent = await ctx.prisma.agent.create({
      data: { workspaceId: 'other', slug: 'main', name: '别人的助手', emoji: '🤖', theme: '别处', isDefault: true },
    });
    res = await request(ctx, 'GET', `/agents/${otherAgent.id}`, { cookie });
    assert.equal(res.status, 404);
    res = await request(ctx, 'PATCH', `/agents/${otherAgent.id}`, { cookie, body: { name: '改别人的' } });
    assert.equal(res.status, 404);
    res = await request(ctx, 'GET', '/agents/manage', { cookie });
    const isolated = (await res.json()) as { agents: { name: string }[] };
    assert.equal(isolated.agents.some((agent) => agent.name === '别人的助手'), false);

    // 新助手沿用默认工具策略
    res = await request(ctx, 'GET', `/agents/${helperId}/tool-policy`, { cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      toolPolicy: { allow: null, deny: [] },
      tools: ['read_skill', 'search_memory', 'get_current_time'],
    });
  } finally {
    await ctx.close();
  }
});
