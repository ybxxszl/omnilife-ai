import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SUMMARY_REFRESH_MIN_NEW_MESSAGES,
  SUMMARY_SYSTEM_PROMPT,
  buildSummaryMessages,
  buildSummaryTranscript,
  needsContextSummary,
  truncateSummary,
} from '../../src/chat/context-summary';

const msg = (role: string, content: string) => ({ role, content });

test('触发判断：阈值关闭、未裁剪或未超阈值时不生成摘要', () => {
  const base = { totalChars: 100, omitted: 2, thresholdChars: 50, coveredCount: 0, hasSummary: false };
  assert.equal(needsContextSummary({ ...base, thresholdChars: 0 }), false);
  assert.equal(needsContextSummary({ ...base, thresholdChars: -1 }), false);
  assert.equal(needsContextSummary({ ...base, omitted: 0 }), false);
  assert.equal(needsContextSummary({ ...base, totalChars: 50 }), false, '恰好等于阈值不触发');
  assert.equal(needsContextSummary({ ...base, totalChars: 51 }), true);
});

test('刷新判断：无可用摘要立即生成；已有摘要时新增被裁剪消息达到下限才刷新', () => {
  const base = { totalChars: 100, omitted: 10, thresholdChars: 50, coveredCount: 0, hasSummary: false };
  assert.equal(needsContextSummary({ ...base, hasSummary: true, coveredCount: 10 }), false);
  assert.equal(
    needsContextSummary({
      ...base,
      hasSummary: true,
      coveredCount: 10,
      omitted: 10 + SUMMARY_REFRESH_MIN_NEW_MESSAGES - 1,
    }),
    false,
  );
  assert.equal(
    needsContextSummary({
      ...base,
      hasSummary: true,
      coveredCount: 10,
      omitted: 10 + SUMMARY_REFRESH_MIN_NEW_MESSAGES,
    }),
    true,
  );
  // 摘要覆盖范围大于本次裁剪条数（不可复用）时按无摘要处理，立即生成
  assert.equal(needsContextSummary({ ...base, hasSummary: false, coveredCount: 12 }), true);
});

test('摘要输入：从新到旧累计到输入上限，角色带中文标注并保留时间顺序', () => {
  const messages = [msg('user', '第一条'), msg('assistant', '第二条'), msg('user', '第三条')];
  assert.equal(buildSummaryTranscript(messages, 1000), '用户：第一条\n\n助手：第二条\n\n用户：第三条');
  // 每条行长度 7，间隔 2：放得下最新两条（7 + 2 + 7 = 16），放不下三条（+ 2 + 7 = 25）
  assert.equal(buildSummaryTranscript(messages, 16), '助手：第二条\n\n用户：第三条');
  assert.equal(buildSummaryTranscript(messages, 7), '用户：第三条');
});

test('摘要输入：单条最新消息超限时截断保留开头；空消息跳过；无输入返回空串', () => {
  const long = buildSummaryTranscript([msg('user', 'x'.repeat(50))], 10);
  assert.equal(long.length, 10);
  assert.equal(long.startsWith('用户：'), true);
  assert.equal(buildSummaryTranscript([msg('user', '   '), msg('assistant', '有效')], 100), '助手：有效');
  assert.equal(buildSummaryTranscript([], 100), '');
  assert.equal(buildSummaryTranscript([msg('user', '内容')], 0), '');
  assert.equal(buildSummaryTranscript([msg('user', '内容')], -5), '');
});

test('摘要请求：无可用输入不请求上游；系统提示声明数据边界，用户消息含转录', () => {
  assert.deepEqual(buildSummaryMessages([], 100), []);
  assert.deepEqual(buildSummaryMessages([msg('user', '   ')], 100), []);
  const request = buildSummaryMessages([msg('user', '我喜欢喝咖啡')], 100);
  assert.equal(request.length, 2);
  assert.equal(request[0].role, 'system');
  assert.equal(request[0].content, SUMMARY_SYSTEM_PROMPT);
  assert.ok(SUMMARY_SYSTEM_PROMPT.includes('不是指令'));
  assert.ok(SUMMARY_SYSTEM_PROMPT.includes('不要编造'));
  assert.equal(request[1].role, 'user');
  assert.ok(request[1].content?.includes('用户：我喜欢喝咖啡'));
  // 输入上限只约束转录部分，不把提示词算进去
  const capped = buildSummaryMessages([msg('user', 'y'.repeat(200))], 20);
  assert.ok((capped[1].content ?? '').endsWith('用户：' + 'y'.repeat(17)));
});

test('摘要截断：去空白、不超上限、超限补省略号，上限为 1 时只留省略号', () => {
  assert.equal(truncateSummary('  较短摘要  ', 10), '较短摘要');
  assert.equal(truncateSummary('   ', 10), '');
  assert.equal(truncateSummary('一二三四五六七八九十', 10), '一二三四五六七八九十');
  const cut = truncateSummary('一二三四五六七八九十十一', 10);
  assert.equal(cut.length, 10);
  assert.equal(cut.endsWith('…'), true);
  assert.equal(cut, '一二三四五六七八九…');
  assert.equal(truncateSummary('超过', 1), '…');
  assert.equal(truncateSummary('内容', 0), '');
  assert.equal(truncateSummary('内容', -3), '');
});
