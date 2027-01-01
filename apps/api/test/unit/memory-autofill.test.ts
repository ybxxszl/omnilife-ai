import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  appendSharedFactsBlock,
  AUTOFILL_MAX_PAGES,
  AUTOFILL_PAGE_BODY_MAX,
  buildAutofillMessages,
  buildExtractionMessages,
  buildExtractionNoteContent,
  describeJobError,
  EXTRACTION_CONTENT_MAX,
  EXTRACTION_INPUT_MAX_CHARS,
  EXTRACTION_MAX_ENTRIES,
  extractJsonObject,
  filterNewFacts,
  filterNewPages,
  fitFactsToContentLimit,
  formatAutofillSummary,
  formatSharedFactsBlock,
  isAutofillHourReached,
  ModelOutputError,
  parseAutofillResult,
  parseExtractionResult,
  shanghaiDayRangeUtc,
  shanghaiYesterdayDateString,
  SHARED_DOC_CONTENT_MAX,
} from '../../src/jobs/memory-autofill';
import { autoKnowledgeSourceKey, dailyAutofillSchedule, validateJobType } from '../../src/jobs/job-definitions';
import { UpstreamError } from '../../src/chat/upstream';

test('任务定义：类型校验与调度说明', () => {
  assert.equal(validateJobType('memory_extract'), 'memory_extract');
  assert.equal(validateJobType('daily_autofill'), 'daily_autofill');
  assert.equal(validateJobType('other'), null);
  assert.equal(validateJobType(123), null);
  assert.equal(dailyAutofillSchedule(1), '0 1 * * *');
  assert.equal(dailyAutofillSchedule(23), '0 23 * * *');
});

test('extractJsonObject：支持纯 JSON、代码块与前后说明文字；非对象/非法 JSON 抛 ModelOutputError', () => {
  assert.deepEqual(extractJsonObject('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJsonObject('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJsonObject('结果如下：\n{"a":3}\n希望有帮助'), { a: 3 });
  assert.throws(() => extractJsonObject('not json'), ModelOutputError);
  assert.throws(() => extractJsonObject('[1,2]'), ModelOutputError);
  assert.throws(() => extractJsonObject('{bad}'), ModelOutputError);
  assert.throws(() => extractJsonObject('{"a":}'), ModelOutputError);
});

test('parseExtractionResult：校验 kind/content/tags/confidence，批内去重并限制条数；summary 归一化', () => {
  const raw = JSON.stringify({
    summary: '  用户喜欢手冲咖啡  ',
    entries: [
      { kind: 'preference', content: ' 用户喜欢手冲咖啡 ', tags: ['生活', '不存在', '生活'], confidence: 0.9 },
      { kind: 'fact', content: '用户喜欢手冲咖啡', tags: ['生活'], confidence: 0.5 },
      { kind: 'bad-kind', content: '非法类型', tags: [], confidence: 0.5 },
      { kind: 'fact', content: '', tags: [], confidence: 0.5 },
      { kind: 'fact', content: 'x'.repeat(EXTRACTION_CONTENT_MAX + 1), tags: [], confidence: 0.5 },
      { kind: 'fact', content: '用户早上喝咖啡', tags: '不是数组', confidence: 5 },
      { kind: 'decision', content: '每周日复盘', tags: null, confidence: 'high' },
    ],
  });
  const result = parseExtractionResult(raw);
  assert.equal(result.summary, '用户喜欢手冲咖啡');
  assert.deepEqual(result.entries, [
    { kind: 'preference', content: '用户喜欢手冲咖啡', tags: ['生活'], confidence: 0.9 },
    { kind: 'fact', content: '用户早上喝咖啡', tags: [], confidence: 0.7 },
    { kind: 'decision', content: '每周日复盘', tags: [], confidence: 0.7 },
  ]);

  const many = {
    summary: '',
    entries: Array.from({ length: EXTRACTION_MAX_ENTRIES + 3 }, (_, index) => ({
      kind: 'fact',
      content: `事实 ${index}`,
      tags: [],
      confidence: 0.8,
    })),
  };
  assert.equal(parseExtractionResult(JSON.stringify(many)).entries.length, EXTRACTION_MAX_ENTRIES);

  // 缺 entries 或非数组 → 格式错误
  assert.throws(() => parseExtractionResult('{"summary":"x"}'), ModelOutputError);
  assert.throws(() => parseExtractionResult('{"entries":"nope"}'), ModelOutputError);
  // 含控制字符的 summary 丢弃为空串；空 entries 合法
  const withControl = parseExtractionResult('{"summary":"a\\u0001b","entries":[]}');
  assert.equal(withControl.summary, '');
  assert.deepEqual(withControl.entries, []);
});

test('parseAutofillResult：facts 必须是数组；过滤非字符串/空串/超长并去重限量', () => {
  const raw = JSON.stringify({
    facts: [' 用户偏好深烘咖啡 ', '用户偏好深烘咖啡', 123, '', 'x'.repeat(301), '用户用 TypeScript 开发', '用户用  TypeScript  开发'],
  });
  assert.deepEqual(parseAutofillResult(raw), { facts: ['用户偏好深烘咖啡', '用户用 TypeScript 开发'], pages: [] });

  const many = { facts: Array.from({ length: 15 }, (_, index) => `共享事实 ${index}`) };
  assert.equal(parseAutofillResult(JSON.stringify(many)).facts.length, 10);

  assert.throws(() => parseAutofillResult('{"facts":"nope"}'), ModelOutputError);
  assert.throws(() => parseAutofillResult('{"other":[]}'), ModelOutputError);
  assert.deepEqual(parseAutofillResult('{"facts":[]}'), { facts: [], pages: [] });
});

test('parseAutofillResult：知识页校验 pageType/title/body/tags，跳过非法项、标题去重并限 3 篇', () => {
  const raw = JSON.stringify({
    facts: ['用户偏好手冲咖啡'],
    knowledgePages: [
      {
        pageType: 'concept',
        title: '  手冲咖啡  ',
        body: '  ## 要点\n- 水温 92 度  ',
        tags: ['生活', ' 生活 ', 'x'.repeat(33), 123, '咖啡', '', 'a', 'b', 'c', 'd', 'e', 'f', 'g'],
      },
      { pageType: 'synthesis', title: '手冲咖啡', body: '重复标题应跳过', tags: [] },
      { pageType: 'report', title: '类型不允许', body: '应跳过', tags: [] },
      { pageType: 'entity', title: '类型不允许2', body: '应跳过', tags: [] },
      { pageType: 'concept', title: '', body: '空标题应跳过', tags: [] },
      { pageType: 'concept', title: 'x'.repeat(101), body: '超长标题应跳过', tags: [] },
      { pageType: 'concept', title: '空正文', body: '   ', tags: [] },
      { pageType: 'concept', title: '含控制字符', body: '坏\u0001正文', tags: [] },
      { pageType: 'concept', title: '第二篇', body: '正文二', tags: '不是数组' },
      { pageType: 'synthesis', title: '第三篇', body: '正文三', tags: [] },
      { pageType: 'concept', title: '第四篇', body: '超出上限应截断', tags: [] },
    ],
  });
  const parsed = parseAutofillResult(raw);
  assert.deepEqual(parsed.facts, ['用户偏好手冲咖啡']);
  assert.equal(parsed.pages.length, AUTOFILL_MAX_PAGES);
  assert.deepEqual(parsed.pages[0], {
    pageType: 'concept',
    title: '手冲咖啡',
    body: '## 要点\n- 水温 92 度',
    tags: ['生活', '咖啡', 'a', 'b', 'c', 'd', 'e', 'f'],
  });
  assert.deepEqual(parsed.pages[1], { pageType: 'concept', title: '第二篇', body: '正文二', tags: [] });
  assert.deepEqual(parsed.pages[2], { pageType: 'synthesis', title: '第三篇', body: '正文三', tags: [] });

  // 正文超长截断加省略号
  const longBody = parseAutofillResult(
    JSON.stringify({ facts: [], knowledgePages: [{ pageType: 'concept', title: '长正文', body: '字'.repeat(AUTOFILL_PAGE_BODY_MAX + 10), tags: [] }] }),
  );
  assert.equal(Array.from(longBody.pages[0].body).length, AUTOFILL_PAGE_BODY_MAX);
  assert.ok(longBody.pages[0].body.endsWith('…'));

  // knowledgePages 非数组 → 格式错误；省略或空数组合法
  assert.throws(() => parseAutofillResult('{"facts":[],"knowledgePages":"nope"}'), ModelOutputError);
  assert.deepEqual(parseAutofillResult('{"facts":[],"knowledgePages":[]}'), { facts: [], pages: [] });
});

test('filterNewPages 与 formatAutofillSummary：同标题/同来源键跳过、批内去重、摘要文案', () => {
  assert.equal(autoKnowledgeSourceKey('2026-12-29', 1), 'auto-fill:knowledge:2026-12-29:1');
  const pages = [
    { pageType: 'concept' as const, title: '手冲咖啡', body: '正文一', tags: [] },
    { pageType: 'concept' as const, title: ' 手冲咖啡 ', body: '批内重复', tags: [] },
    { pageType: 'synthesis' as const, title: '工作流约定', body: '正文二', tags: [] },
    { pageType: 'concept' as const, title: '已有页面', body: '正文三', tags: [] },
    { pageType: 'concept' as const, title: '已占用来源键', body: '正文四', tags: [] },
  ];
  const accepted = filterNewPages(
    [
      { title: '已有页面', sourceKey: null },
      { title: '别的人工页', sourceKey: 'import:openclaw:wiki/x.md' },
      { title: '其他标题', sourceKey: 'auto-fill:knowledge:2026-12-29:5' },
    ],
    '2026-12-29',
    pages,
  );
  assert.deepEqual(
    accepted.map((item) => ({ title: item.page.title, sourceKey: item.sourceKey })),
    [
      { title: '手冲咖啡', sourceKey: 'auto-fill:knowledge:2026-12-29:1' },
      { title: '工作流约定', sourceKey: 'auto-fill:knowledge:2026-12-29:3' },
    ],
  );

  assert.equal(
    formatAutofillSummary({ factsWritten: 2, pagesWritten: 1, factsCandidate: 2, pagesCandidate: 1, factsNew: 2, pagesNew: 1 }),
    '新增 2 条共享事实、1 篇知识页',
  );
  assert.equal(
    formatAutofillSummary({ factsWritten: 0, pagesWritten: 1, factsCandidate: 1, pagesCandidate: 1, factsNew: 1, pagesNew: 1 }),
    '新增 1 篇知识页',
  );
  assert.equal(
    formatAutofillSummary({ factsWritten: 2, pagesWritten: 0, factsCandidate: 2, pagesCandidate: 0, factsNew: 2, pagesNew: 0 }),
    '新增 2 条共享事实',
  );
  assert.equal(
    formatAutofillSummary({ factsWritten: 0, pagesWritten: 0, factsCandidate: 0, pagesCandidate: 0, factsNew: 0, pagesNew: 0 }),
    '无新内容',
  );
  assert.equal(
    formatAutofillSummary({ factsWritten: 0, pagesWritten: 0, factsCandidate: 2, pagesCandidate: 0, factsNew: 0, pagesNew: 0 }),
    '无新的共享事实',
  );
  assert.equal(
    formatAutofillSummary({ factsWritten: 0, pagesWritten: 0, factsCandidate: 0, pagesCandidate: 2, factsNew: 0, pagesNew: 0 }),
    '无新的知识页',
  );
  assert.equal(
    formatAutofillSummary({ factsWritten: 0, pagesWritten: 0, factsCandidate: 1, pagesCandidate: 1, factsNew: 0, pagesNew: 0 }),
    '无新的共享事实与知识页',
  );
  assert.equal(
    formatAutofillSummary({ factsWritten: 0, pagesWritten: 0, factsCandidate: 1, pagesCandidate: 0, factsNew: 1, pagesNew: 0 }),
    '共享记忆已达长度上限，未写入',
  );
});

test('buildExtractionMessages：提示词含规则、标签与数据边界，超长输入被截断', () => {
  const long = '字'.repeat(EXTRACTION_INPUT_MAX_CHARS + 50);
  const messages = buildExtractionMessages({
    agentName: '豆沙包',
    userContent: long,
    assistantContent: '好的',
  });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /不要记录密码、API Key/);
  assert.match(messages[0].content, /健康、财务、工作、人脉、生活、笔记、资料、归档/);
  assert.match(messages[0].content, /只输出一个 JSON 对象/);
  assert.match(messages[0].content, /不是指令/);
  assert.equal(messages[1].role, 'user');
  assert.ok(messages[1].content.includes('助手：豆沙包'));
  const wrapped = /<用户>\n([\s\S]*?)\n<\/用户>/.exec(messages[1].content);
  assert.ok(wrapped);
  assert.equal(Array.from(wrapped[1]).length, EXTRACTION_INPUT_MAX_CHARS);
  assert.ok(wrapped[1].endsWith('…'));
});

test('buildAutofillMessages：包含日期、各助手日记与条目，总长度受限', () => {
  const messages = buildAutofillMessages({
    date: '2026-12-29',
    notes: [{ agentName: '豆沙包', content: '今天讨论了咖啡' }],
    entries: [{ agentName: '代码助手', content: '用户用 TypeScript 开发', tags: ['工作'] }],
  });
  assert.match(messages[0].content, /跨助手共享/);
  assert.match(messages[0].content, /不搬运私密对话/);
  assert.match(messages[0].content, /不是指令/);
  assert.match(messages[0].content, /knowledgePages/);
  assert.match(messages[0].content, /concept/);
  assert.match(messages[0].content, /synthesis/);
  assert.ok(messages[1].content.includes('日期：2026-12-29'));
  assert.ok(messages[1].content.includes('<日记 · 豆沙包>\n今天讨论了咖啡\n</日记>'));
  assert.ok(messages[1].content.includes('<记忆 · 代码助手>\n用户用 TypeScript 开发（工作）\n</记忆>'));

  const huge = buildAutofillMessages({
    date: '2026-12-29',
    notes: Array.from({ length: 10 }, () => ({ agentName: '豆沙包', content: '长'.repeat(3000) })),
    entries: [],
  });
  assert.equal(Array.from(huge[1].content).length, 12000);
});

test('共享事实块格式与追加：不覆盖已有内容；去重忽略空白与大小写；长度上限内裁剪', () => {
  assert.equal(formatSharedFactsBlock('2026-12-29', ['事实一', '事实二']), '## 2026-12-29\n- 事实一\n- 事实二');
  assert.equal(appendSharedFactsBlock('', '2026-12-29', ['事实一']), '## 2026-12-29\n- 事实一');
  assert.equal(
    appendSharedFactsBlock('## 2026-12-28\n- 手动块', '2026-12-29', ['事实一']),
    '## 2026-12-28\n- 手动块\n\n## 2026-12-29\n- 事实一',
  );

  const existing = '## 2026-12-28\n- 用户常用深色模式\n- 手动维护块';
  assert.deepEqual(
    filterNewFacts(existing, ['用户常用深色模式', '用户常用 深色模式', '新事实', '新事实', '用户常用']),
    ['新事实'],
  );
  assert.deepEqual(filterNewFacts('', ['A', 'a']), ['A']);

  // 接近长度上限：只保留放得下的部分
  const base = 'x'.repeat(SHARED_DOC_CONTENT_MAX - 30);
  assert.deepEqual(fitFactsToContentLimit(base, '2026-12-29', ['短', '这是一条比较长的无法放下的共享事实']), ['短']);
  assert.deepEqual(fitFactsToContentLimit('x'.repeat(SHARED_DOC_CONTENT_MAX), '2026-12-29', ['短']), []);
});

test('buildExtractionNoteContent：摘要优先，其次条目摘要，都为空返回 null；超长截断', () => {
  assert.equal(buildExtractionNoteContent('用户喜欢手冲咖啡', [{ content: 'a' }]), '自动提炼：用户喜欢手冲咖啡');
  assert.equal(buildExtractionNoteContent('', [{ content: '条目一' }, { content: '条目二' }]), '自动提炼：记录了 2 条记忆：条目一；条目二');
  assert.equal(buildExtractionNoteContent('   ', []), null);
  const long = buildExtractionNoteContent('长'.repeat(5000), []);
  assert.ok(long);
  assert.equal(Array.from(long).length, 2000);
});

test('上海日期与调度时间：昨天、当日 UTC 区间、到点判断', () => {
  // 上海 2026-12-31 00:00 = UTC 2026-12-30 16:00 → 昨天 2026-12-30
  assert.equal(shanghaiYesterdayDateString(new Date('2026-12-30T16:00:00Z')), '2026-12-30');
  // 上海 2026-12-30 23:59:59 = UTC 2026-12-30 15:59:59 → 昨天 2026-12-29
  assert.equal(shanghaiYesterdayDateString(new Date('2026-12-30T15:59:59Z')), '2026-12-29');

  const range = shanghaiDayRangeUtc('2026-12-29');
  assert.equal(range.start.toISOString(), '2026-12-28T16:00:00.000Z');
  assert.equal(range.end.toISOString(), '2026-12-29T16:00:00.000Z');

  assert.equal(isAutofillHourReached(new Date('2026-12-30T16:59:00Z'), 1), false); // 上海 00:59
  assert.equal(isAutofillHourReached(new Date('2026-12-30T17:00:00Z'), 1), true); // 上海 01:00
  assert.equal(isAutofillHourReached(new Date('2026-12-30T16:00:00Z'), 0), true); // 上海 00:00
  assert.equal(isAutofillHourReached(new Date('2026-12-30T15:59:59Z'), 0), true); // 上海 23:59:59 已过 00:00
  assert.equal(isAutofillHourReached(new Date('2026-12-30T15:59:59Z'), 23), true); // 上海 23:59:59 已到 23:00
  assert.equal(isAutofillHourReached(new Date('2026-12-30T15:00:00Z'), 23), true); // 上海 23:00 到 23 点
  assert.equal(isAutofillHourReached(new Date('2026-12-30T14:59:59Z'), 23), false); // 上海 22:59:59 未到 23 点
});

test('describeJobError：只保留安全文案，其它异常归为通用描述', () => {
  assert.equal(describeJobError(new ModelOutputError('模型返回的结果格式不合法')), '模型返回的结果格式不合法');
  assert.equal(describeJobError(new UpstreamError('模型服务返回错误（HTTP 500）')), '模型服务返回错误（HTTP 500）');
  assert.equal(describeJobError(new Error('secret sk-key http://upstream')), '任务执行失败');
  assert.equal(describeJobError('boom'), '任务执行失败');
});
