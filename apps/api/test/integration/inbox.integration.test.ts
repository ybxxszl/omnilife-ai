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

interface InboxExportBody {
  generatedAt: string;
  total: number;
  truncated: boolean;
  items: InboxItemView[];
}

test('场景 1/4/9（收件箱按任务筛选与导出）：taskId 与 none 过滤、组合条件、导出结构与空间隔离', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    for (const [method, endpoint] of [
      ['GET', '/inbox/export'],
      ['GET', '/inbox?taskId=task-1'],
    ] as const) {
      const res = await request(ctx, method, endpoint);
      assert.equal(res.status, 401, `${method} ${endpoint} 应 401`);
    }

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    const taskA = await ctx.prisma.scheduledTask.create({
      data: {
        workspaceId: 'personal',
        name: '任务甲',
        prompt: '甲指令',
        agentId: main.id,
        schedule: '0 8 * * *',
        delivery: 'inbox',
      },
    });
    const taskB = await ctx.prisma.scheduledTask.create({
      data: {
        workspaceId: 'personal',
        name: '任务乙',
        prompt: '乙指令',
        agentId: main.id,
        schedule: '0 9 * * *',
        delivery: 'inbox',
      },
    });

    const a1 = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', taskId: taskA.id, title: '甲的未读', content: '内容甲', createdAt: new Date(BASE_TIME + 1000) },
    });
    const a2 = await ctx.prisma.inboxItem.create({
      data: {
        workspaceId: 'personal',
        taskId: taskA.id,
        title: '甲的已读',
        content: '内容甲已读',
        readAt: new Date(BASE_TIME + 2500),
        createdAt: new Date(BASE_TIME + 2000),
      },
    });
    const b1 = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', taskId: taskB.id, title: '乙的未读', content: '内容乙', createdAt: new Date(BASE_TIME + 3000) },
    });
    const orphan = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '孤儿条目', content: '已删除任务的内容', createdAt: new Date(BASE_TIME + 4000) },
    });
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherItem = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'other', taskId: taskA.id, title: '别人的条目', content: '内容甲', createdAt: new Date(BASE_TIME + 5000) },
    });

    // 按任务筛选：仅该任务条目，unreadCount 仍为空间未读总数
    const onlyA = (await (await request(ctx, 'GET', `/inbox?taskId=${taskA.id}`, { cookie })).json()) as InboxListBody;
    assert.deepEqual(
      onlyA.items.map((item) => item.id),
      [a2.id, a1.id],
    );
    assert.equal(onlyA.unreadCount, 3);
    assert.equal(onlyA.nextCursor, null);
    const onlyAUnread = (await (
      await request(ctx, 'GET', `/inbox?taskId=${taskA.id}&unread=true`, { cookie })
    ).json()) as InboxListBody;
    assert.deepEqual(
      onlyAUnread.items.map((item) => item.id),
      [a1.id],
    );
    const onlyNone = (await (await request(ctx, 'GET', '/inbox?taskId=none', { cookie })).json()) as InboxListBody;
    assert.deepEqual(
      onlyNone.items.map((item) => item.id),
      [orphan.id],
    );
    // 任务筛选与关键词、游标分页组合
    const comboPage1 = (await (
      await request(ctx, 'GET', `/inbox?taskId=${taskA.id}&q=${encodeURIComponent('甲')}&limit=1`, { cookie })
    ).json()) as InboxListBody;
    assert.deepEqual(
      comboPage1.items.map((item) => item.id),
      [a2.id],
    );
    assert.equal(comboPage1.nextCursor, a2.id);
    const comboPage2 = (await (
      await request(
        ctx,
        'GET',
        `/inbox?taskId=${taskA.id}&q=${encodeURIComponent('甲')}&limit=1&cursor=${a2.id}`,
        { cookie },
      )
    ).json()) as InboxListBody;
    assert.deepEqual(
      comboPage2.items.map((item) => item.id),
      [a1.id],
    );
    assert.equal(comboPage2.nextCursor, null);
    // 不存在或他空间的任务 id 仅返回空列表，不报错也不泄露
    const unknownTask = (await (await request(ctx, 'GET', '/inbox?taskId=not-exist', { cookie })).json()) as InboxListBody;
    assert.deepEqual(unknownTask.items, []);
    assert.equal(unknownTask.unreadCount, 3);
    const otherTask = (await (await request(ctx, 'GET', `/inbox?taskId=${taskA.id}`, { cookie })).json()) as InboxListBody;
    assert.equal(otherTask.items.some((item) => item.id === otherItem.id), false);

    // 非法 taskId 400
    for (const query of ['taskId=', 'taskId=%20%20', `taskId=${'a'.repeat(101)}`, 'taskId=a%00b', 'taskId=a&taskId=b']) {
      const res = await request(ctx, 'GET', `/inbox?${query}`, { cookie });
      assert.equal(res.status, 400, `${query} 应 400`);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }

    // 导出：结构、排序与筛选，不含他空间条目
    const exported = (await (await request(ctx, 'GET', '/inbox/export', { cookie })).json()) as InboxExportBody;
    assert.equal(typeof exported.generatedAt, 'string');
    assert.equal(exported.total, 4);
    assert.equal(exported.truncated, false);
    assert.deepEqual(
      exported.items.map((item) => item.id),
      [orphan.id, b1.id, a2.id, a1.id],
    );
    assert.equal(exported.items[0].taskName, null);
    assert.equal(exported.items[1].taskName, '任务乙');
    const exportedA = (await (
      await request(ctx, 'GET', `/inbox/export?taskId=${taskA.id}&q=${encodeURIComponent('甲')}`, { cookie })
    ).json()) as InboxExportBody;
    assert.equal(exportedA.total, 2);
    assert.deepEqual(
      exportedA.items.map((item) => item.id),
      [a2.id, a1.id],
    );
    const exportedUnread = (await (await request(ctx, 'GET', '/inbox/export?unread=true', { cookie })).json()) as InboxExportBody;
    assert.equal(exportedUnread.total, 3);
    const exportedNone = (await (await request(ctx, 'GET', '/inbox/export?taskId=none', { cookie })).json()) as InboxExportBody;
    assert.deepEqual(
      exportedNone.items.map((item) => item.id),
      [orphan.id],
    );
    const exportedEmpty = (await (
      await request(ctx, 'GET', `/inbox/export?q=${encodeURIComponent('不存在的关键词')}`, { cookie })
    ).json()) as InboxExportBody;
    assert.deepEqual(exportedEmpty.items, []);
    assert.equal(exportedEmpty.total, 0);
    assert.equal(exportedEmpty.truncated, false);
    for (const query of [`q=${'a'.repeat(101)}`, 'unread=yes', 'taskId=']) {
      const res = await request(ctx, 'GET', `/inbox/export?${query}`, { cookie });
      assert.equal(res.status, 400, `export ${query} 应 400`);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }
  } finally {
    await ctx.close();
  }
});

test('场景 2/3/9（收件箱批量删除与清空）：命中数、未读数、400/403 与空间隔离', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    for (const [method, endpoint, body] of [
      ['POST', '/inbox/bulk-delete', { ids: ['x'] }],
      ['POST', '/inbox/clear', undefined],
    ] as const) {
      const res = await request(ctx, method, endpoint, { body });
      assert.equal(res.status, 401, `${method} ${endpoint} 应 401`);
    }

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const i1 = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '未读一', content: '内容一' },
    });
    const i2 = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '已读二', content: '内容二', readAt: new Date(BASE_TIME) },
    });
    const i3 = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '未读三', content: '内容三' },
    });
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherItem = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'other', title: '别人的条目', content: '别人的内容' },
    });

    // 非法 Origin 403 且不删除
    const badOriginBulk = await request(ctx, 'POST', '/inbox/bulk-delete', {
      cookie,
      origin: 'http://evil.example',
      body: { ids: [i1.id] },
    });
    assert.equal(badOriginBulk.status, 403);
    assert.ok(await ctx.prisma.inboxItem.findUnique({ where: { id: i1.id } }));
    const badOriginClear = await request(ctx, 'POST', '/inbox/clear', {
      cookie,
      origin: 'http://evil.example',
    });
    assert.equal(badOriginClear.status, 403);
    assert.equal(await ctx.prisma.inboxItem.count({ where: { workspaceId: 'personal' } }), 3);

    // 非法请求体 400
    for (const body of [
      {},
      { ids: [] },
      { ids: 'x' },
      { ids: [i1.id, 1] },
      { ids: [''] },
      { ids: ['a'.repeat(101)] },
      { ids: ['a\u0000b'] },
      { ids: Array.from({ length: 101 }, (_, index) => `id-${index}`) },
    ]) {
      const res = await request(ctx, 'POST', '/inbox/bulk-delete', { cookie, body });
      assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 40)} 应 400`);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }
    const noBody = await request(ctx, 'POST', '/inbox/bulk-delete', { cookie });
    assert.equal(noBody.status, 400);

    // 批量删除：重复 id 去重、不存在与他空间 id 不计入，未读数同步
    const bulk = await request(ctx, 'POST', '/inbox/bulk-delete', {
      cookie,
      body: { ids: [i1.id, i2.id, i1.id, 'not-exist', otherItem.id] },
    });
    assert.equal(bulk.status, 200);
    assert.deepEqual(await bulk.json(), { deleted: 2, unreadCount: 1 });
    assert.equal(await ctx.prisma.inboxItem.findUnique({ where: { id: i1.id } }), null);
    assert.equal(await ctx.prisma.inboxItem.findUnique({ where: { id: i2.id } }), null);
    assert.ok(await ctx.prisma.inboxItem.findUnique({ where: { id: i3.id } }));
    assert.ok(await ctx.prisma.inboxItem.findUnique({ where: { id: otherItem.id } }));

    // 再次删除已删条目：删除 0 条，未读数不变
    const again = await request(ctx, 'POST', '/inbox/bulk-delete', { cookie, body: { ids: [i1.id] } });
    assert.deepEqual(await again.json(), { deleted: 0, unreadCount: 1 });

    // 清空收件箱：只清当前空间，未读归零，重复调用幂等
    const cleared = await request(ctx, 'POST', '/inbox/clear', { cookie });
    assert.equal(cleared.status, 200);
    assert.deepEqual(await cleared.json(), { deleted: 1, unreadCount: 0 });
    assert.deepEqual(await (await request(ctx, 'GET', '/inbox', { cookie })).json(), {
      items: [],
      unreadCount: 0,
      nextCursor: null,
    });
    assert.deepEqual(await (await request(ctx, 'GET', '/inbox/unread-count', { cookie })).json(), { unreadCount: 0 });
    assert.ok(await ctx.prisma.inboxItem.findUnique({ where: { id: otherItem.id } }));
    const clearedAgain = await request(ctx, 'POST', '/inbox/clear', { cookie });
    assert.deepEqual(await clearedAgain.json(), { deleted: 0, unreadCount: 0 });
  } finally {
    await ctx.close();
  }
});

test('场景 1/4/9（收件箱时间范围筛选与导出）：from/to 含边界、组合筛选、非法参数 400 与空间隔离', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const hour = 60 * 60 * 1000;
    const iso = (offset: number): string => new Date(BASE_TIME + offset).toISOString();
    for (const [method, endpoint] of [
      ['GET', `/inbox?from=${encodeURIComponent(iso(hour))}`],
      ['GET', `/inbox/export?to=${encodeURIComponent(iso(hour))}`],
    ] as const) {
      const res = await request(ctx, method, endpoint);
      assert.equal(res.status, 401, `${method} ${endpoint} 应 401`);
    }

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    const task = await ctx.prisma.scheduledTask.create({
      data: {
        workspaceId: 'personal',
        name: '时间任务',
        prompt: '时间指令',
        agentId: main.id,
        schedule: '0 8 * * *',
        delivery: 'inbox',
      },
    });

    const i0 = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '零点', content: '最早的内容', createdAt: new Date(BASE_TIME) },
    });
    const i1 = await ctx.prisma.inboxItem.create({
      data: {
        workspaceId: 'personal',
        taskId: task.id,
        title: '一点简报',
        content: '一点的内容',
        createdAt: new Date(BASE_TIME + hour),
      },
    });
    const i2 = await ctx.prisma.inboxItem.create({
      data: {
        workspaceId: 'personal',
        taskId: task.id,
        title: '两点简报',
        content: '两点的内容',
        readAt: new Date(BASE_TIME + 2 * hour + 1000),
        createdAt: new Date(BASE_TIME + 2 * hour),
      },
    });
    const i3 = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'personal', title: '三点', content: '最晚的简报', createdAt: new Date(BASE_TIME + 3 * hour) },
    });
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherItem = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'other', title: '别人的简报', content: '别人的内容', createdAt: new Date(BASE_TIME + hour) },
    });

    const ids = async (query: string): Promise<string[]> => {
      const body = (await (await request(ctx, 'GET', `/inbox?${query}`, { cookie })).json()) as InboxListBody;
      return body.items.map((item) => item.id);
    };

    // 只传 from / 只传 to：含边界
    assert.deepEqual(await ids(`from=${encodeURIComponent(iso(hour))}`), [i3.id, i2.id, i1.id]);
    assert.deepEqual(await ids(`to=${encodeURIComponent(iso(hour))}`), [i1.id, i0.id]);
    // from 与 to 同时传：含两端边界；from = to 只命中该时刻
    assert.deepEqual(await ids(`from=${encodeURIComponent(iso(hour))}&to=${encodeURIComponent(iso(2 * hour))}`), [i2.id, i1.id]);
    assert.deepEqual(await ids(`from=${encodeURIComponent(iso(hour))}&to=${encodeURIComponent(iso(hour))}`), [i1.id]);
    // 时区偏移与 UTC 等价：09:00+08:00 = 01:00Z
    assert.deepEqual(await ids('from=2027-01-01T09%3A00%3A00%2B08%3A00'), [i3.id, i2.id, i1.id]);
    // 空白 from/to 视为未提供
    assert.deepEqual(await ids('from=%20%20&to='), [i3.id, i2.id, i1.id, i0.id]);
    // 与 q / unread / taskId / 游标分页组合
    const combo = (await (
      await request(
        ctx,
        'GET',
        `/inbox?q=${encodeURIComponent('简报')}&from=${encodeURIComponent(iso(hour))}&to=${encodeURIComponent(iso(3 * hour))}&limit=2`,
        { cookie },
      )
    ).json()) as InboxListBody;
    assert.deepEqual(
      combo.items.map((item) => item.id),
      [i3.id, i2.id],
    );
    assert.equal(combo.nextCursor, i2.id);
    assert.equal(combo.unreadCount, 3);
    const comboNext = (await (
      await request(
        ctx,
        'GET',
        `/inbox?q=${encodeURIComponent('简报')}&from=${encodeURIComponent(iso(hour))}&to=${encodeURIComponent(iso(3 * hour))}&limit=2&cursor=${i2.id}`,
        { cookie },
      )
    ).json()) as InboxListBody;
    assert.deepEqual(
      comboNext.items.map((item) => item.id),
      [i1.id],
    );
    assert.equal(comboNext.nextCursor, null);
    assert.deepEqual(
      await ids(`taskId=${task.id}&unread=true&from=${encodeURIComponent(iso(hour))}`),
      [i1.id],
    );
    // 空间隔离：他空间条目即使落在时间范围内也不出现
    assert.equal((await ids(`from=${encodeURIComponent(iso(hour))}`)).includes(otherItem.id), false);

    // 导出沿用相同时间范围与组合筛选
    const exported = (await (
      await request(ctx, 'GET', `/inbox/export?from=${encodeURIComponent(iso(hour))}&to=${encodeURIComponent(iso(2 * hour))}`, { cookie })
    ).json()) as InboxExportBody;
    assert.equal(exported.total, 2);
    assert.deepEqual(
      exported.items.map((item) => item.id),
      [i2.id, i1.id],
    );
    const exportedCombo = (await (
      await request(
        ctx,
        'GET',
        `/inbox/export?q=${encodeURIComponent('简报')}&taskId=${task.id}&from=${encodeURIComponent(iso(2 * hour))}`,
        { cookie },
      )
    ).json()) as InboxExportBody;
    assert.deepEqual(
      exportedCombo.items.map((item) => item.id),
      [i2.id],
    );

    // 非法 from/to 400（列表与导出一致）
    for (const query of [
      'from=2027-01-01',
      'from=2027-01-01T00%3A00%3A00',
      'from=2027-02-30T00%3A00%3A00Z',
      'to=not-a-date',
      'from=2027-01-01T00%3A00%3A00Z&to=2026-12-31T23%3A59%3A59Z',
      `from=${'2'.repeat(41)}`,
      'from=a%00b',
      'from=2027-01-01T00%3A00%3A00Z&from=2027-01-02T00%3A00%3A00Z',
    ]) {
      for (const endpoint of ['/inbox', '/inbox/export']) {
        const res = await request(ctx, 'GET', `${endpoint}?${query}`, { cookie });
        assert.equal(res.status, 400, `${endpoint}?${query} 应 400`);
        assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
      }
    }
    // 非法时间范围不影响既有数据
    assert.equal(await ctx.prisma.inboxItem.count({ where: { workspaceId: 'personal' } }), 4);
  } finally {
    await ctx.close();
  }
});
