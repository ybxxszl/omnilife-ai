import assert from 'node:assert/strict';
import { test } from 'node:test';

import { shanghaiDateString } from '../../src/memory/memory-input';
import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp } from './helpers';

const EMPTY_MODEL_ENV: Record<string, string> = {
  MODEL_BASE_URL: '',
  MODEL_API_KEY: '',
  MODEL_NAME: '',
  MODEL_FALLBACK_BASE_URL: '',
  MODEL_FALLBACK_API_KEY: '',
  MODEL_FALLBACK_NAME: '',
};

interface SseEvent {
  event: string;
  data: unknown;
}

function parseSse(text: string): SseEvent[] {
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .map((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1] ?? '';
      const dataLine = /^data: (.+)$/m.exec(block)?.[1] ?? 'null';
      return { event, data: JSON.parse(dataLine) };
    });
}

interface EntryView {
  id: string;
  agentId: string | null;
  kind: string;
  content: string;
  privacyTier: string;
  source: string;
  status: string;
}

interface NoteView {
  agentId: string;
  date: string;
  content: string;
}

test('场景 1/2/3/4（对话内「记住」指令）：未配置模型下写入私有记忆与当日日记、SSE 回复、变体与边界', async () => {
  await resetDatabase();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    // 未登录 401、跨站 403
    const unauth = await request(ctx, 'POST', '/conversations', { body: {} });
    assert.equal(unauth.status, 401);

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const created = await request(ctx, 'POST', '/conversations', { cookie, body: {} });
    assert.equal(created.status, 201);
    const conversation = ((await created.json()) as { conversation: { id: string; agentId: string; title: string } })
      .conversation;

    const badOrigin = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie,
      origin: 'http://evil.example',
      body: { content: '记住：跨站内容' },
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(await ctx.prisma.memoryEntry.count(), 0);

    // 记住指令：未配置模型仍 200 SSE，写入记忆条目与当日日记
    const res = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie,
      body: { content: '  记住：我喜欢喝乌龙茶  ' },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    const events = parseSse(await res.text());
    assert.deepEqual(
      events.map((item) => item.event),
      ['delta', 'done'],
    );
    assert.deepEqual(events[0].data, { text: '好的，记住了：我喜欢喝乌龙茶' });
    const done = events[1].data as {
      message: { role: string; content: string };
      conversation: { id: string; title: string };
    };
    assert.equal(done.message.role, 'assistant');
    assert.equal(done.message.content, '好的，记住了：我喜欢喝乌龙茶');
    assert.equal(done.conversation.id, conversation.id);
    assert.equal(done.conversation.title, '记住：我喜欢喝乌龙茶');

    // 消息落库：用户 + 助手各一条；无工具确认记录
    const messages = await ctx.prisma.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, 'user');
    assert.equal(messages[0].content, '记住：我喜欢喝乌龙茶');
    assert.equal(messages[1].role, 'assistant');
    assert.equal(messages[1].content, '好的，记住了：我喜欢喝乌龙茶');
    assert.equal(await ctx.prisma.toolConfirmation.count(), 0);

    // 记忆条目：当前助手私有、fact、manual、sourceRef 为会话 id
    const entries = await ctx.prisma.memoryEntry.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].agentId, conversation.agentId);
    assert.equal(entries[0].kind, 'fact');
    assert.equal(entries[0].content, '我喜欢喝乌龙茶');
    assert.equal(entries[0].privacyTier, 'private');
    assert.equal(entries[0].source, 'manual');
    assert.equal(entries[0].sourceRef, conversation.id);
    assert.equal(entries[0].confidence, 1);
    assert.deepEqual(entries[0].tags, []);

    // 当日日记：Asia/Shanghai 日期、按助手、`### HH:mm` 分块与「记住：」前缀
    const today = shanghaiDateString(new Date());
    const notes = await ctx.prisma.dailyNote.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(notes.length, 1);
    assert.equal(notes[0].agentId, conversation.agentId);
    assert.equal(notes[0].date, today);
    assert.match(notes[0].content, /^### \d{2}:\d{2}\n记住：我喜欢喝乌龙茶$/);

    // 经既有记忆 API 可读回
    const listEntries = (await (await request(ctx, 'GET', '/memory/entries?kind=fact', { cookie })).json()) as {
      entries: EntryView[];
    };
    assert.equal(listEntries.entries.length, 1);
    assert.equal(listEntries.entries[0].content, '我喜欢喝乌龙茶');
    assert.equal(listEntries.entries[0].privacyTier, 'private');
    const listNotes = (await (await request(ctx, 'GET', '/memory/daily-notes', { cookie })).json()) as {
      notes: NoteView[];
    };
    assert.equal(listNotes.notes.length, 1);
    assert.ok(listNotes.notes[0].content.includes('记住：我喜欢喝乌龙茶'));

    // 变体：`/记住 内容` 与 `记住，内容`；同一会话继续对话，不要求模型配置
    for (const [variant, remembered] of [
      ['/记住 明天九点开会', '明天九点开会'],
      ['记住，我对花生过敏', '我对花生过敏'],
    ] as const) {
      const variantRes = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
        cookie,
        body: { content: variant },
      });
      assert.equal(variantRes.status, 200, `${variant} 应成功`);
      const variantEvents = parseSse(await variantRes.text());
      assert.deepEqual(variantEvents[0].data, { text: `好的，记住了：${remembered}` });
    }
    assert.equal(await ctx.prisma.memoryEntry.count({ where: { workspaceId: 'personal' } }), 3);
    const noteAfterVariants = await ctx.prisma.dailyNote.findFirstOrThrow({
      where: { workspaceId: 'personal', agentId: conversation.agentId, date: today },
    });
    assert.equal((noteAfterVariants.content.match(/^### \d{2}:\d{2}$/gm) ?? []).length, 3);
    assert.ok(noteAfterVariants.content.includes('记住：明天九点开会'));
    assert.ok(noteAfterVariants.content.includes('记住：我对花生过敏'));

    // 非指令与超长内容按普通消息处理：未配置模型仍 400 MODEL_NOT_CONFIGURED，不写记忆
    for (const content of [
      '记住了吗？',
      '记住：',
      '帮我记住这件事',
      `记住：${'记'.repeat(501)}`,
    ]) {
      const normal = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
        cookie,
        body: { content },
      });
      assert.equal(normal.status, 400, `${JSON.stringify(content).slice(0, 30)} 应 400`);
      assert.equal(((await normal.json()) as { code: string }).code, 'MODEL_NOT_CONFIGURED');
    }
    // 含 NUL 等控制字符的消息在内容校验阶段即 400 VALIDATION_ERROR，不写记忆
    const control = await request(ctx, 'POST', `/conversations/${conversation.id}/messages`, {
      cookie,
      body: { content: '记住：坏\u0000内容' },
    });
    assert.equal(control.status, 400);
    assert.equal(((await control.json()) as { code: string }).code, 'VALIDATION_ERROR');
    assert.equal(await ctx.prisma.memoryEntry.count({ where: { workspaceId: 'personal' } }), 3);
    assert.equal(await ctx.prisma.message.count({ where: { conversationId: conversation.id } }), 6);

    // 空间隔离：他空间条目/日记不可见
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherEntry = await ctx.prisma.memoryEntry.create({
      data: {
        workspaceId: 'other',
        agentId: conversation.agentId,
        kind: 'fact',
        content: '别人的秘密',
        privacyTier: 'private',
        source: 'manual',
      },
    });
    const otherList = (await (await request(ctx, 'GET', '/memory/entries?kind=fact', { cookie })).json()) as {
      entries: EntryView[];
    };
    assert.equal(otherList.entries.some((entry) => entry.id === otherEntry.id), false);
    assert.equal(otherList.entries.length, 3);
  } finally {
    await ctx.close();
  }
});
