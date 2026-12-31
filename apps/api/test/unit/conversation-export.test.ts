import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildAllConversationsExport,
  buildConversationExport,
  buildConversationMarkdown,
  formatShanghaiTimestamp,
} from '../../src/chat/conversation-export';

const conversation = {
  id: '11111111-2222-3333-4444-555555555555',
  title: '咖啡 / 计划?',
  createdAt: new Date('2026-12-31T01:00:00Z'),
  updatedAt: new Date('2026-12-31T02:30:05Z'),
  agent: { name: '小助手', slug: 'main', emoji: '🤖' },
};

test('formatShanghaiTimestamp：UTC+8 格式化 YYYY-MM-DD HH:mm:ss', () => {
  assert.equal(formatShanghaiTimestamp(new Date('2026-12-31T01:00:00Z')), '2026-12-31 09:00:00');
  assert.equal(formatShanghaiTimestamp(new Date('2026-12-31T16:30:05Z')), '2027-01-01 00:30:05');
});

test('buildConversationExport：Markdown 含标题、助手、时间、消息与历史工具调用回放；空会话仍合法', () => {
  const messages = [
    {
      id: 'm1',
      role: 'user' as const,
      content: '帮我看看今天的安排',
      createdAt: new Date('2026-12-31T01:00:00Z'),
      toolCalls: [],
    },
    {
      id: 'm2',
      role: 'assistant' as const,
      content: '好的，已经帮你查过了。',
      createdAt: new Date('2026-12-31T01:00:05Z'),
      toolCalls: [
        {
          id: 'c1',
          name: 'get_current_time',
          kind: 'read' as const,
          status: 'done' as const,
          arguments: '{}',
          summary: '当前时间 2026-12-31 09:00:00',
        },
        {
          id: 'c2',
          name: 'save_memory',
          kind: 'write' as const,
          status: 'denied' as const,
          arguments: '{"content":"记住这个"}',
          summary: '用户拒绝',
        },
        {
          id: 'c3',
          name: 'mcp__docs__search',
          kind: 'write' as const,
          status: 'timeout' as const,
          arguments: '{"query":"很长的查询"}',
          summary: '确认超时',
        },
        {
          id: 'c4',
          name: 'read_skill',
          kind: 'read' as const,
          status: 'failed' as const,
          arguments: '',
          summary: '未找到技能',
        },
      ],
    },
  ];
  const exported = buildConversationExport({
    conversation,
    messages,
    exportedAt: new Date('2026-12-31T03:00:00Z'),
  });
  assert.equal(exported.filename.endsWith('.md'), true);
  assert.equal(exported.filename.includes('11111111'), true);
  const md = exported.markdown;
  assert.ok(md.startsWith('# 咖啡 / 计划?\n'));
  assert.ok(md.includes('- 助手：🤖 小助手（main）'));
  assert.ok(md.includes('- 会话创建：2026-12-31 09:00:00'));
  assert.ok(md.includes('- 最后更新：2026-12-31 10:30:05'));
  assert.ok(md.includes('- 消息数：2'));
  assert.ok(md.includes('## 用户 · 2026-12-31 09:00:00'));
  assert.ok(md.includes('## 助手 · 2026-12-31 09:00:05'));
  assert.ok(md.includes('好的，已经帮你查过了。'));
  assert.ok(md.includes('### 工具调用'));
  assert.ok(md.includes('- [已完成] get_current_time（只读）：当前时间 2026-12-31 09:00:00'));
  assert.ok(md.includes('- [已拒绝] save_memory（写入）：用户拒绝'));
  assert.ok(md.includes('- [确认超时] mcp__docs__search（写入）：确认超时'));
  assert.ok(md.includes('- [失败] read_skill（只读）：未找到技能'));
  assert.ok(md.includes('参数：{"content":"记住这个"}'));
  assert.equal(md.includes('允许'), false);
  assert.equal(md.includes('拒绝执行'), false);
  // 用户消息下不出现工具调用小节
  assert.equal(md.split('### 工具调用').length, 2);

  // 空会话仍返回合法 Markdown
  const empty = buildConversationMarkdown(conversation, []);
  assert.ok(empty.includes('# 咖啡 / 计划?'));
  assert.ok(empty.includes('- 消息数：0'));
  assert.ok(empty.includes('（暂无消息）'));
  assert.ok(empty.endsWith('\n'));
});

test('buildConversationMarkdown：工具参数预览超长截断；无摘要时使用占位', () => {
  const md = buildConversationMarkdown(conversation, [
    {
      id: 'm1',
      role: 'assistant',
      content: '已完成。',
      createdAt: new Date('2026-12-31T01:00:00Z'),
      toolCalls: [
        {
          id: 'c1',
          name: 'save_knowledge_page',
          kind: 'write',
          status: 'done',
          arguments: JSON.stringify({ title: '长参数', body: 'x'.repeat(800) }),
          summary: '',
        },
      ],
    },
  ]);
  assert.ok(md.includes('- [已完成] save_knowledge_page（写入）：（无摘要）'));
  assert.ok(md.includes('…'));
  assert.equal(md.includes('x'.repeat(600)), false);
});

test('buildAllConversationsExport：每会话一个文件、路径去重、汇总会话与消息数、bytes 为 UTF-8 字节数', () => {
  const exported = buildAllConversationsExport({
    conversations: [
      {
        conversation,
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: '你好',
            createdAt: new Date('2026-12-31T01:00:00Z'),
            toolCalls: [],
          },
        ],
      },
      {
        conversation: { ...conversation, id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', title: '第二个会话' },
        messages: [],
      },
    ],
    generatedAt: new Date('2026-12-31T03:00:00Z'),
  });
  assert.equal(exported.generatedAt, '2026-12-31T03:00:00.000Z');
  assert.deepEqual(exported.summary, { conversations: 2, messages: 1 });
  assert.equal(exported.files.length, 2);
  assert.ok(exported.files.every((file) => file.path.startsWith('conversations/') && file.path.endsWith('.md')));
  assert.notEqual(exported.files[0].path, exported.files[1].path);
  assert.equal(exported.files[0].bytes, Buffer.byteLength(exported.files[0].content, 'utf8'));
  assert.ok(exported.files[0].content.includes('你好'));

  // 同名同 id 前缀碰撞时改用完整 id 去重
  const collided = buildAllConversationsExport({
    conversations: [
      { conversation: { ...conversation, id: '11111111-aaaa' }, messages: [] },
      { conversation: { ...conversation, id: '11111111-bbbb' }, messages: [] },
    ],
    generatedAt: new Date('2026-12-31T03:00:00Z'),
  });
  assert.notEqual(collided.files[0].path, collided.files[1].path);
  assert.ok(collided.files[1].path.includes('11111111-bbbb'));
});
