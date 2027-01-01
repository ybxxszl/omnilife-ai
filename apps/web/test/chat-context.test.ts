import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describeContextNotice, parseContextNotice } from '../src/lib/chat-context';

test('上下文提示解析：合法结构保留字段，非法结构返回 null', () => {
  assert.deepEqual(parseContextNotice({ trimmedMessages: 3, summarized: true }), {
    trimmedMessages: 3,
    summarized: true,
  });
  assert.deepEqual(parseContextNotice({ trimmedMessages: 1, summarized: false }), {
    trimmedMessages: 1,
    summarized: false,
  });
  assert.equal(parseContextNotice(undefined), null);
  assert.equal(parseContextNotice(null), null);
  assert.equal(parseContextNotice('x'), null);
  assert.equal(parseContextNotice({ trimmedMessages: 0, summarized: false }), null);
  assert.equal(parseContextNotice({ trimmedMessages: -1, summarized: false }), null);
  assert.equal(parseContextNotice({ trimmedMessages: 1.5, summarized: false }), null);
  assert.equal(parseContextNotice({ trimmedMessages: '2', summarized: false }), null);
  assert.equal(parseContextNotice({ trimmedMessages: 2 }), null);
  assert.equal(parseContextNotice({ trimmedMessages: 2, summarized: 'yes' }), null);
});

test('上下文提示文案（D-064）：无摘要提示未带入，有摘要提示已压缩，不展示内部预算', () => {
  assert.equal(
    describeContextNotice({ trimmedMessages: 2, summarized: false }),
    '这段对话有点长了，较早的 2 条消息没有带入上下文。',
  );
  assert.equal(
    describeContextNotice({ trimmedMessages: 5, summarized: true }),
    '这段对话有点长了，较早的 5 条消息已压缩为摘要带入上下文。',
  );
  const text = describeContextNotice({ trimmedMessages: 1, summarized: true });
  assert.equal(text.includes('CONTEXT_'), false);
  assert.equal(text.includes('12000'), false);
});
