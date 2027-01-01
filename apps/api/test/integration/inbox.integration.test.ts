import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp } from './helpers';

interface InboxItemView {
  id: string;
  title: string;
  content: string;
  taskId: string | null;
  taskName: string | null;
  runId: string | null;
  readAt: string | null;
  createdAt: string;
}

interface InboxListBody {
  items: InboxItemView[];
  unreadCount: number;
  nextCursor: string | null;
}

const BASE_TIME = Date.parse('2027-01-01T00:00:00.000Z');

test('场景 1/2/4（收件箱搜索与游标分页）：关键词匹配标题或内容、游标翻页无重复、非法参数 400', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    for (const [method, endpoint] of [
      ['GET', '/inbox?q=%E7%AE%80%E6%8A%A5'],
      ['GET', '/inbox?cursor=item-1'],
    ] as const) {
      const res = await request(ctx, method, endpoint);
      assert.equal(res.status, 401, `${method} ${endpoint} 应 401`);
    }

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    const empty = await request(ctx, 'GET', '/inbox', { cookie });
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { items: [], unreadCount: 0, nextCursor: null });

    // 构造 5 条：时间从旧到新 A..E；C 已读，其余未读
    const a = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '每日简报', content: '第一条简报内容', createdAt: new Date(BASE_TIME + 1000) },
    });
    const b = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: 'Weekly Report', content: 'weekly summary 简报', createdAt: new Date(BASE_TIME + 2000) },
    });
    const c = await ctx.prisma.inboxItem.create({
      data: {
        workspaceId: 'personal',
        title: '会议提醒',
        content: '今天下午三点开会，讨论每日简报计划',
        createdAt: new Date(BASE_TIME + 3000),
        readAt: new Date(BASE_TIME + 3500),
      },
    });
    const d = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '快递通知', content: '包裹已到，请查看简报', createdAt: new Date(BASE_TIME + 4000) },
    });
    const e = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '系统消息', content: '欢迎使用', createdAt: new Date(BASE_TIME + 5000) },
    });

    // 默认列表：按 createdAt desc, id desc；5 条未超默认 20 条，nextCursor 为 null
    const all = (await (await request(ctx, 'GET', '/inbox', { cookie })).json()) as InboxListBody;
    assert.equal(all.unreadCount, 4);
    assert.equal(all.nextCursor, null);
    assert.deepEqual(
      all.items.map((item) => item.id),
      [e.id, d.id, c.id, b.id, a.id],
    );
    assert.notEqual(all.items[2].readAt, null);

    // 游标分页 limit=2：三页依次 E/D、C/B、A，无重复无遗漏
    const page1 = (await (await request(ctx, 'GET', '/inbox?limit=2', { cookie })).json()) as InboxListBody;
    assert.deepEqual(
      page1.items.map((item) => item.id),
      [e.id, d.id],
    );
    assert.equal(page1.nextCursor, d.id);
    assert.equal(page1.unreadCount, 4);
    const page2 = (await (await request(ctx, 'GET', `/inbox?limit=2&cursor=${d.id}`, { cookie })).json()) as InboxListBody;
    assert.deepEqual(
      page2.items.map((item) => item.id),
      [c.id, b.id],
    );
    assert.equal(page2.nextCursor, b.id);
    const page3 = (await (await request(ctx, 'GET', `/inbox?limit=2&cursor=${b.id}`, { cookie })).json()) as InboxListBody;
    assert.deepEqual(
      page3.items.map((item) => item.id),
      [a.id],
    );
    assert.equal(page3.nextCursor, null);

    // 关键词：标题或内容、大小写不敏感、去首尾空白
    const weekly = (await (await request(ctx, 'GET', '/inbox?q=weekly', { cookie })).json()) as InboxListBody;
    assert.deepEqual(
      weekly.items.map((item) => item.id),
      [b.id],
    );
    assert.equal(weekly.unreadCount, 4);
    const brief = (await (
      await request(ctx, 'GET', `/inbox?q=${encodeURIComponent('  简报  ')}`, { cookie })
    ).json()) as InboxListBody;
    assert.deepEqual(
      brief.items.map((item) => item.id),
      [d.id, c.id, b.id, a.id],
    );
    const briefUnread = (await (
      await request(ctx, 'GET', `/inbox?q=${encodeURIComponent('简报')}&unread=true&limit=2`, { cookie })
    ).json()) as InboxListBody;
    assert.deepEqual(
      briefUnread.items.map((item) => item.id),
      [d.id, b.id],
    );
    assert.equal(briefUnread.nextCursor, b.id);
    assert.equal(briefUnread.unreadCount, 4);
    const briefUnreadPage2 = (await (
      await request(ctx, 'GET', `/inbox?q=${encodeURIComponent('简报')}&unread=true&limit=2&cursor=${b.id}`, { cookie })
    ).json()) as InboxListBody;
    assert.deepEqual(
      briefUnreadPage2.items.map((item) => item.id),
      [a.id],
    );
    assert.equal(briefUnreadPage2.nextCursor, null);
    const noMatch = (await (
      await request(ctx, 'GET', `/inbox?q=${encodeURIComponent('不存在的关键词')}`, { cookie })
    ).json()) as InboxListBody;
    assert.deepEqual(noMatch.items, []);
    assert.equal(noMatch.nextCursor, null);
    assert.equal(noMatch.unreadCount, 4);

    // 空白关键词视为未提供
    const blank = (await (await request(ctx, 'GET', '/inbox?q=%20%20', { cookie })).json()) as InboxListBody;
    assert.equal(blank.items.length, 5);

    // 非法参数 400
    const tooLong = 'a'.repeat(101);
    for (const query of [
      `q=${tooLong}`,
      'q=a%00b',
      'q=a&q=b',
      'cursor=not-exist',
      'cursor=',
      'cursor=item%00x',
      'limit=0',
      'limit=101',
      'limit=abc',
      'unread=yes',
    ]) {
      const res = await request(ctx, 'GET', `/inbox?${query}`, { cookie });
      assert.equal(res.status, 400, `${query} 应 400`);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }

    // 空间隔离：他空间条目不出现在列表/搜索结果，且其 id 不能作为游标
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherItem = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'other', title: '别人的简报', content: '别人的内容' },
    });
    const personal = (await (
      await request(ctx, 'GET', `/inbox?q=${encodeURIComponent('简报')}`, { cookie })
    ).json()) as InboxListBody;
    assert.equal(personal.items.some((item) => item.id === otherItem.id), false);
    const otherCursor = await request(ctx, 'GET', `/inbox?cursor=${otherItem.id}`, { cookie });
    assert.equal(otherCursor.status, 400);
    const otherSearch = (await (
      await request(ctx, 'GET', `/inbox?q=${encodeURIComponent('别人')}`, { cookie })
    ).json()) as InboxListBody;
    assert.equal(otherSearch.items.length, 0);
  } finally {
    await ctx.close();
  }
});

test('场景 3/9（收件箱删除）：204 空响应、不存在或他空间 404、非法 Origin 403 与未读数同步', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const unauth = await request(ctx, 'DELETE', '/inbox/x');
    assert.equal(unauth.status, 401);

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    const unreadItem = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '未读条目', content: '未读内容' },
    });
    const readItem = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '已读条目', content: '已读内容', readAt: new Date(BASE_TIME) },
    });
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherItem = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'other', title: '别人的收件箱', content: '别人的内容' },
    });

    // 非法 Origin 403 且不删除
    const badOrigin = await request(ctx, 'DELETE', `/inbox/${unreadItem.id}`, {
      cookie,
      origin: 'http://evil.example',
    });
    assert.equal(badOrigin.status, 403);
    assert.ok(await ctx.prisma.inboxItem.findUnique({ where: { id: unreadItem.id } }));

    // 他空间条目 404 且不删除
    const otherDelete = await request(ctx, 'DELETE', `/inbox/${otherItem.id}`, { cookie });
    assert.equal(otherDelete.status, 404);
    assert.equal(((await otherDelete.json()) as { code: string }).code, 'NOT_FOUND');
    assert.ok(await ctx.prisma.inboxItem.findUnique({ where: { id: otherItem.id } }));

    // 不存在 404
    const missing = await request(ctx, 'DELETE', '/inbox/not-exist', { cookie });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { code: string }).code, 'NOT_FOUND');

    // 删除自己的未读条目：204 空响应，未读数同步减少
    const deleted = await request(ctx, 'DELETE', `/inbox/${unreadItem.id}`, { cookie });
    assert.equal(deleted.status, 204);
    assert.equal(await deleted.text(), '');
    assert.equal(await ctx.prisma.inboxItem.findUnique({ where: { id: unreadItem.id } }), null);
    assert.deepEqual(await (await request(ctx, 'GET', '/inbox/unread-count', { cookie })).json(), { unreadCount: 0 });
    const afterDelete = (await (await request(ctx, 'GET', '/inbox', { cookie })).json()) as InboxListBody;
    assert.deepEqual(
      afterDelete.items.map((item) => item.id),
      [readItem.id],
    );
    assert.equal(afterDelete.unreadCount, 0);
    assert.equal(afterDelete.nextCursor, null);

    // 重复删除 404
    const again = await request(ctx, 'DELETE', `/inbox/${unreadItem.id}`, { cookie });
    assert.equal(again.status, 404);

    // 删除已读条目后为空；全部已读仍幂等
    const deletedRead = await request(ctx, 'DELETE', `/inbox/${readItem.id}`, { cookie });
    assert.equal(deletedRead.status, 204);
    assert.deepEqual(await (await request(ctx, 'GET', '/inbox', { cookie })).json(), {
      items: [],
      unreadCount: 0,
      nextCursor: null,
    });
    const readAll = await request(ctx, 'POST', '/inbox/read-all', { cookie });
    assert.deepEqual(await readAll.json(), { updated: 0, unreadCount: 0 });

    // 他空间条目不受影响
    assert.ok(await ctx.prisma.inboxItem.findUnique({ where: { id: otherItem.id } }));
  } finally {
    await ctx.close();
  }
});
