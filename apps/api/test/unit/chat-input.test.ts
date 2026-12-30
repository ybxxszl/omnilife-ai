import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_CONVERSATION_TITLE,
  TITLE_MAX_LENGTH,
  MESSAGE_MAX_LENGTH,
  deriveConversationTitle,
  validateAgentId,
  validateConversationTitle,
  validateMessageContent,
} from '../../src/chat/chat-input';

test('会话标题：去首尾空白后 1–100 字符，拒绝空串与控制字符', () => {
  assert.equal(validateConversationTitle('  我的会话  '), '我的会话');
  assert.equal(validateConversationTitle('t'.repeat(TITLE_MAX_LENGTH)), 't'.repeat(TITLE_MAX_LENGTH));
  for (const value of [undefined, 1, '', '   ', 't'.repeat(TITLE_MAX_LENGTH + 1), 'a\nb', 'a\u0000b']) {
    assert.equal(validateConversationTitle(value), null, `应拒绝：${JSON.stringify(value)?.slice(0, 30)}`);
  }
});

test('消息内容：去首尾空白后 1–8000 字符，保留换行与制表，拒绝其他控制字符', () => {
  assert.equal(validateMessageContent('  你好\n世界\t!  '), '你好\n世界\t!');
  assert.equal(validateMessageContent('m'.repeat(MESSAGE_MAX_LENGTH)), 'm'.repeat(MESSAGE_MAX_LENGTH));
  for (const value of [
    undefined,
    42,
    '',
    '   ',
    'm'.repeat(MESSAGE_MAX_LENGTH + 1),
    'a\u0000b',
    'a\u0008b',
    'a\u000bb',
    'a\u007fb',
  ]) {
    assert.equal(validateMessageContent(value), null, `应拒绝：${JSON.stringify(value)?.slice(0, 30)}`);
  }
});

test('助手 ID：去首尾空白后 1–100 字符，拒绝空串、非字符串与控制字符', () => {
  assert.equal(validateAgentId('  agent-1  '), 'agent-1');
  assert.equal(validateAgentId('a'.repeat(100)), 'a'.repeat(100));
  for (const value of [undefined, null, 1, '', '   ', 'a'.repeat(101), 'a\nb', 'a\u0000b']) {
    assert.equal(validateAgentId(value), null, `应拒绝：${JSON.stringify(value)?.slice(0, 30)}`);
  }
});

test('自动标题：取去空白后前 20 个字符（按码点，不截断代理对）', () => {
  assert.equal(DEFAULT_CONVERSATION_TITLE, '新会话');
  assert.equal(deriveConversationTitle('  你好，帮我写一封请假邮件给部门经理，说明周五需要处理家里的事情  '), '你好，帮我写一封请假邮件给部门经理，说明');
  assert.equal(Array.from(deriveConversationTitle('一二三四五六七八九十一二三四五六七八九十多出来')).length, 20);
  const emoji = deriveConversationTitle('😀'.repeat(25));
  assert.equal(Array.from(emoji).length, 20);
  assert.equal(emoji, '😀'.repeat(20));
});
