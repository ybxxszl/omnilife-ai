import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { SseParser } from '@omnilife/shared';
import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp } from './helpers';

interface RecordedRequest {
  body: { messages?: { role: string; content: string }[] } | null;
}

async function startFakeUpstream(): Promise<{
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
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

interface ProfilePayload {
  profile: { content: string; updatedAt: string | null };
}

async function expectError(res: Response, status: number, code: string): Promise<void> {
  assert.equal(res.status, status);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, code);
}

async function readSseAll(res: Response): Promise<{ event: string; data: Record<string, unknown> }[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const push = (items: { event: string; data: string }[]): void => {
    for (const item of items) events.push({ event: item.event, data: JSON.parse(item.data) as Record<string, unknown> });
  };
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) {
      push([...parser.push(decoder.decode()), ...parser.end()]);
      break;
    }
    push(parser.push(decoder.decode(chunk.value, { stream: true })));
  }
  return events;
}

test('场景 2：用户画像 API（鉴权、初始/清空、保存覆盖、校验、Origin、空间隔离）与对话上下文注入', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({
    MODEL_BASE_URL: `${upstream.baseUrl}/`,
    MODEL_API_KEY: 'sk-fake-profile-secret-1234',
    MODEL_NAME: 'fake-profile-model',
    MODEL_FALLBACK_BASE_URL: '',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: '',
  });
  try {
    // 未登录 401
    let res = await request(ctx, 'GET', '/memory/profile');
    await expectError(res, 401, 'UNAUTHENTICATED');
    res = await request(ctx, 'PUT', '/memory/profile', { body: { content: '未登录' } });
    await expectError(res, 401, 'UNAUTHENTICATED');

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    // 初始：种子已写入默认用户画像
    res = await request(ctx, 'GET', '/memory/profile', { cookie });
    assert.equal(res.status, 200);
    const seeded = (await res.json()) as ProfilePayload;
    assert.ok(seeded.profile.content.length > 0);
    assert.ok(!Number.isNaN(Date.parse(seeded.profile.updatedAt ?? '')));

    // 无记录时返回空画像
    await ctx.prisma.userProfile.deleteMany({ where: { workspaceId: 'personal' } });
    res = await request(ctx, 'GET', '/memory/profile', { cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { profile: { content: '', updatedAt: null } });

    // 保存：去首尾空白、保留换行与制表
    const firstContent = '  # 关于我\n\n- 名字：测试用户\n- 喜欢\t美式咖啡  ';
    res = await request(ctx, 'PUT', '/memory/profile', { cookie, body: { content: firstContent } });
    assert.equal(res.status, 200);
    const saved = (await res.json()) as ProfilePayload;
    assert.equal(saved.profile.content, '# 关于我\n\n- 名字：测试用户\n- 喜欢\t美式咖啡');
    assert.ok(!Number.isNaN(Date.parse(saved.profile.updatedAt ?? '')));
    res = await request(ctx, 'GET', '/memory/profile', { cookie });
    assert.deepEqual(await res.json(), saved);

    // 再次保存覆盖
    res = await request(ctx, 'PUT', '/memory/profile', { cookie, body: { content: '第二版画像' } });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as ProfilePayload).profile.content, '第二版画像');
    const row = await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'personal' } });
    assert.equal(row.content, '第二版画像');

    // 空串与纯空白可清空（记录保留、updatedAt 更新）
    res = await request(ctx, 'PUT', '/memory/profile', { cookie, body: { content: '   ' } });
    assert.equal(res.status, 200);
    const cleared = (await res.json()) as ProfilePayload;
    assert.equal(cleared.profile.content, '');
    assert.ok(cleared.profile.updatedAt !== null);

    // 非法 body 400 VALIDATION_ERROR，且不写库
    for (const body of [
      {},
      { content: 123 },
      { content: null },
      { content: ['a'] },
      { content: 'x'.repeat(20001) },
      { content: 'a\u0000b' },
      { content: 'a\u0007b' },
      [],
    ]) {
      res = await request(ctx, 'PUT', '/memory/profile', { cookie, body });
      await expectError(res, 400, 'VALIDATION_ERROR');
    }
    const afterInvalid = await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'personal' } });
    assert.equal(afterInvalid.content, '');

    // 非法 Origin 403
    res = await request(ctx, 'PUT', '/memory/profile', {
      cookie,
      origin: 'http://evil.example',
      body: { content: '不应保存' },
    });
    await expectError(res, 403, 'FORBIDDEN_ORIGIN');
    assert.equal(
      (await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'personal' } })).content,
      '',
    );

    // 空间隔离：他空间画像不受影响
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    await ctx.prisma.userProfile.create({ data: { workspaceId: 'other', content: '别的空间画像' } });
    res = await request(ctx, 'PUT', '/memory/profile', { cookie, body: { content: '本空间画像' } });
    assert.equal(res.status, 200);
    const otherRow = await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'other' } });
    assert.equal(otherRow.content, '别的空间画像');
    res = await request(ctx, 'GET', '/memory/profile', { cookie });
    assert.equal(((await res.json()) as ProfilePayload).profile.content, '本空间画像');

    // 保存后对话上下文立即注入新画像
    res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    assert.equal(res.status, 201);
    const conversation = ((await res.json()) as { conversation: { id: string } }).conversation;
    res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie,
      body: { content: '你还记得我是谁吗' },
    });
    assert.equal(res.status, 200);
    await readSseAll(res);
    const system = upstream.requests[0]?.body?.messages?.find((message) => message.role === 'system')?.content ?? '';
    assert.ok(system.includes('# 用户画像'));
    assert.ok(system.includes('本空间画像'));

    // 清空后系统上下文不再包含旧画像
    res = await request(ctx, 'PUT', '/memory/profile', { cookie, body: { content: '' } });
    assert.equal(res.status, 200);
    res = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    const conversation2 = ((await res.json()) as { conversation: { id: string } }).conversation;
    res = await request(ctx, 'POST', `/conversations/${conversation2.id}/messages`, {
      cookie,
      body: { content: '再问一次' },
    });
    assert.equal(res.status, 200);
    await readSseAll(res);
    const system2 = upstream.requests[1]?.body?.messages?.find((message) => message.role === 'system')?.content ?? '';
    assert.equal(system2.includes('# 用户画像'), false);
    assert.equal(system2.includes('本空间画像'), false);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});
