import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_CONVERSATION_TITLE,
  TITLE_MAX_LENGTH,
  MESSAGE_MAX_LENGTH,
  REMEMBER_COMMAND_MAX,
  deriveConversationTitle,
  parseRememberCommand,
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

test('对话内「记住」指令（D-069）：前缀与分隔符、去空白、长度上限与控制字符', () => {
  assert.equal(REMEMBER_COMMAND_MAX, 500);
  assert.equal(parseRememberCommand('记住：我喜欢喝乌龙茶'), '我喜欢喝乌龙茶');
  assert.equal(parseRememberCommand('记住:我喜欢喝乌龙茶'), '我喜欢喝乌龙茶');
  assert.equal(parseRememberCommand('记住，我对花生过敏'), '我对花生过敏');
  assert.equal(parseRememberCommand('记住, 我对花生过敏'), '我对花生过敏');
  assert.equal(parseRememberCommand('记住 明天九点开会'), '明天九点开会');
  assert.equal(parseRememberCommand('/记住 明天九点开会'), '明天九点开会');
  assert.equal(parseRememberCommand('  /记住：多行\n内容\t制表  '), '多行\n内容\t制表');
  assert.equal(parseRememberCommand(`记住：${'记'.repeat(REMEMBER_COMMAND_MAX)}`), '记'.repeat(REMEMBER_COMMAND_MAX));
  for (const value of [
    '记住了吗？',
    '记住',
    '记住：',
    '记住：   ',
    '/记住',
    '/记住：',
    '帮我记住这件事',
    `记住：${'记'.repeat(REMEMBER_COMMAND_MAX + 1)}`,
    '记住：坏\u0000内容',
    '记住：坏\u0007内容',
    '记住\n内容',
  ]) {
    assert.equal(parseRememberCommand(value), null, `应不匹配：${JSON.stringify(value).slice(0, 30)}`);
  }
});
