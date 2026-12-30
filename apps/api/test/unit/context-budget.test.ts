import assert from 'node:assert/strict';
import { test } from 'node:test';

import { trimHistoryToBudget } from '../../src/chat/context-budget';

const msg = (role: string, content: string) => ({ role, content });

test('历史预算：未超限时全部保留、不省略', () => {
  const messages = [msg('user', '你好'), msg('assistant', '你好呀'), msg('user', '在吗')];
  const result = trimHistoryToBudget(messages, 1000);
  assert.deepEqual(result.messages, messages);
  assert.equal(result.omitted, 0);
});

test('历史预算：超限时从旧到新丢弃，保留当前用户消息', () => {
  const messages = [
    msg('user', 'a'.repeat(50)),
    msg('assistant', 'b'.repeat(50)),
    msg('user', 'c'.repeat(50)),
    msg('assistant', 'd'.repeat(10)),
    msg('user', '当前消息'),
  ];
  const result = trimHistoryToBudget(messages, 100);
  // 从新到旧：当前消息 4 字 + assistant 10 字 + user 50 字 = 64 ≤ 100；再加 assistant 50 超限
  assert.deepEqual(result.messages.map((m) => m.content), ['c'.repeat(50), 'd'.repeat(10), '当前消息']);
  assert.equal(result.omitted, 2);
});

test('历史预算：当前用户消息单条超预算仍保留，其余全部省略', () => {
  const messages = [msg('user', '旧消息'), msg('assistant', '旧回复'), msg('user', 'x'.repeat(200))];
  const result = trimHistoryToBudget(messages, 50);
  assert.deepEqual(result.messages, [msg('user', 'x'.repeat(200))]);
  assert.equal(result.omitted, 2);
});

test('历史预算：预算为 0 或负数时仅保留最新一条；空数组返回空', () => {
  const messages = [msg('user', '一'), msg('assistant', '二'), msg('user', '三')];
  assert.deepEqual(trimHistoryToBudget(messages, 0), { messages: [msg('user', '三')], omitted: 2 });
  assert.deepEqual(trimHistoryToBudget(messages, -10), { messages: [msg('user', '三')], omitted: 2 });
  assert.deepEqual(trimHistoryToBudget([], 100), { messages: [], omitted: 0 });
  assert.deepEqual(trimHistoryToBudget([msg('user', '唯一')], 0), { messages: [msg('user', '唯一')], omitted: 0 });
});

test('历史预算：恰好等于预算时保留', () => {
  const messages = [msg('user', '12345'), msg('assistant', '67890')];
  const result = trimHistoryToBudget(messages, 10);
  assert.equal(result.omitted, 0);
  assert.equal(result.messages.length, 2);
});
