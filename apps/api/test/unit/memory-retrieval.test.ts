import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildMemorySection,
  extractQueryTerms,
  MEMORY_SECTION_NOTE,
  MEMORY_SECTION_TITLE,
  rankEntries,
  rankKnowledgePages,
} from '../../src/memory/memory-retrieval';

const DATE_A = new Date('2026-12-20T02:00:00Z');
const DATE_B = new Date('2026-12-28T02:00:00Z');

function entry(overrides: Partial<Parameters<typeof rankEntries>[0][number]> = {}) {
  return {
    id: 'e1',
    agentId: 'agent-main',
    content: '用户喜欢喝美式咖啡',
    tags: ['生活'],
    privacyTier: 'private' as const,
    updatedAt: DATE_A,
    ...overrides,
  };
}

function doc(overrides: Partial<{ id: string; agentId: string | null; kind: 'memory' | 'shared'; title: string; content: string; updatedAt: Date }> = {}) {
  return {
    id: 'd1',
    agentId: 'agent-main',
    kind: 'memory' as const,
    title: '长期记忆',
    content: '用户长期目标是做一个个人 AI 中枢。',
    updatedAt: DATE_A,
    ...overrides,
  };
}

test('关键词抽取：英文词优先、中文二元切分、去重、上限 10 个', () => {
  assert.deepEqual(extractQueryTerms('TypeScript 泛型'), ['typescript', '泛型']);
  assert.deepEqual(extractQueryTerms('咖啡'), ['咖啡']);
  const terms = extractQueryTerms('帮我推荐一下咖啡');
  assert.deepEqual(terms.slice(0, 4), ['帮我', '我推', '推荐', '荐一']);
  assert.equal(terms.length, 7);
  assert.equal(new Set(terms).size, terms.length);
  assert.deepEqual(extractQueryTerms('   '), []);
  assert.deepEqual(extractQueryTerms('a'), []);
  assert.deepEqual(extractQueryTerms('A1 b-2'), ['a1', 'b-2']);
});

test('条目排序：命中关键词多者优先，其次更新时间倒序；未命中最近条目补足名额', () => {
  const entries = [
    entry({ id: 'old-unmatched', content: '很久以前的事', updatedAt: new Date('2026-01-01T00:00:00Z') }),
    entry({ id: 'new-unmatched', content: '最近的事', updatedAt: DATE_B }),
    entry({ id: 'one-hit', content: '喜欢咖啡', updatedAt: DATE_A }),
    entry({ id: 'two-hits', content: '每天喝咖啡，也喜欢手冲咖啡', updatedAt: DATE_A }),
  ];
  const ranked = rankEntries(entries, extractQueryTerms('咖啡 手冲'), 3);
  assert.deepEqual(ranked.map((item) => item.id), ['two-hits', 'one-hit', 'new-unmatched']);
});

test('知识库排序：只保留命中项；无关键词或无命中返回空', () => {
  const pages = [
    { id: 'p1', title: '咖啡冲煮', pageType: 'concept', tags: ['生活'], body: '手冲水温 92 度', updatedAt: DATE_A },
    { id: 'p2', title: '理财入门', pageType: 'concept', tags: ['财务'], body: '基金定投', updatedAt: DATE_B },
  ];
  assert.deepEqual(rankKnowledgePages(pages, extractQueryTerms('咖啡')).map((p) => p.id), ['p1']);
  assert.deepEqual(rankKnowledgePages(pages, []), []);
  assert.deepEqual(rankKnowledgePages(pages, extractQueryTerms('编程')), []);
});

test('记忆分区：无内容或预算为 0 返回空串；有内容时带标题、数据声明与来源标注', () => {
  assert.equal(buildMemorySection({ entries: [], dailyNotes: [], documents: [], knowledgePages: [], query: '咖啡', budgetChars: 4000 }), '');
  assert.equal(
    buildMemorySection({ entries: [entry()], dailyNotes: [], documents: [], knowledgePages: [], query: '咖啡', budgetChars: 0 }),
    '',
  );
  const section = buildMemorySection({
    entries: [
      entry({ id: 'e1', content: '用户喜欢喝美式咖啡', privacyTier: 'private', updatedAt: DATE_A }),
      entry({ id: 'e2', agentId: null, content: '家里 Wi-Fi 是豆沙包之家', privacyTier: 'shared', updatedAt: DATE_B }),
    ],
    dailyNotes: [{ date: '2026-12-29', content: '今天讨论了咖啡。' }],
    documents: [doc()],
    knowledgePages: [
      { id: 'p1', title: '咖啡冲煮', pageType: 'concept', tags: ['生活'], body: '手冲水温 92 度', updatedAt: DATE_A },
    ],
    query: '帮我推荐咖啡',
    budgetChars: 4000,
  });
  assert.ok(section.startsWith(`${MEMORY_SECTION_TITLE}\n\n${MEMORY_SECTION_NOTE}`));
  assert.ok(section.includes('- [记忆 · 私有 · 2026-12-20] 用户喜欢喝美式咖啡'));
  assert.ok(section.includes('- [记忆 · 共享 · 2026-12-28] 家里 Wi-Fi 是豆沙包之家'));
  assert.ok(section.includes('## 日记 · 2026-12-29\n[日记 · 2026-12-29] 今天讨论了咖啡。'));
  assert.ok(section.includes('## 长期记忆 · 私有 · 长期记忆\n[长期记忆 · 私有 · 长期记忆] 用户长期目标是做一个个人 AI 中枢。'));
  assert.ok(section.includes('## 知识库 · concept · 咖啡冲煮\n[知识库 · concept · 咖啡冲煮] 手冲水温 92 度'));
  // 顺序：条目 → 日记 → 文档 → 知识库
  const order = ['[记忆 · 私有', '[记忆 · 共享', '[日记 ·', '[长期记忆 · 私有', '[知识库 ·'];
  const indexes = order.map((token) => section.indexOf(token));
  assert.equal(indexes.every((value, i) => value >= 0 && (i === 0 || value > indexes[i - 1])), true);
});

test('记忆分区：共享文档标注为共享记忆；仅命中关键词的知识页注入；超长内容截断', () => {
  const section = buildMemorySection({
    entries: [entry({ content: '长'.repeat(500) })],
    dailyNotes: [],
    documents: [doc({ id: 'd2', agentId: null, kind: 'shared', title: '共享环境', content: '常用编辑器是 VS Code。' })],
    knowledgePages: [
      { id: 'p1', title: '咖啡冲煮', pageType: 'concept', tags: ['生活'], body: '手冲水温 92 度', updatedAt: DATE_A },
      { id: 'p2', title: '理财入门', pageType: 'concept', tags: ['财务'], body: '基金定投', updatedAt: DATE_A },
    ],
    query: '咖啡',
    budgetChars: 4000,
  });
  assert.ok(section.includes('## 共享记忆 · 共享环境\n[共享记忆 · 共享环境] 常用编辑器是 VS Code。'));
  assert.ok(section.includes('咖啡冲煮'));
  assert.equal(section.includes('理财入门'), false);
  // 条目正文最多 300 字符（含省略号）
  const entryLine = section.split('\n').find((line) => line.startsWith('- [记忆 · 私有'));
  assert.ok(entryLine);
  assert.ok(Array.from(entryLine).length <= 300 + '- [记忆 · 私有 · 2026-12-20] '.length);
  assert.ok(entryLine.endsWith('…'));
});

test('记忆分区：严格受字符预算限制，放不下时截断当前块并停止；预算过小返回空串', () => {
  const entries = Array.from({ length: 5 }, (_, i) =>
    entry({ id: `e${i}`, content: `第 ${i} 条记忆：${'内容'.repeat(20)}`, updatedAt: new Date(DATE_A.getTime() + i * 1000) }),
  );
  const input = {
    entries,
    dailyNotes: [{ date: '2026-12-29', content: '日记'.repeat(200) }],
    documents: [doc({ content: '文档'.repeat(300) })],
    knowledgePages: [],
    query: '记忆',
  };
  for (const budget of [0, 10, 60, 200, 500, 1200]) {
    const section = buildMemorySection({ ...input, budgetChars: budget });
    assert.ok(section.length <= budget, `预算 ${budget} 下长度 ${section.length} 超限`);
  }
  const mid = buildMemorySection({ ...input, budgetChars: 400 });
  assert.ok(mid.length <= 400);
  assert.ok(mid.startsWith(MEMORY_SECTION_TITLE));
  // 只放得下标题与声明、放不下任何块时返回空串
  const tiny = buildMemorySection({ ...input, budgetChars: MEMORY_SECTION_TITLE.length + MEMORY_SECTION_NOTE.length + 4 });
  assert.equal(tiny, '');
});

test('记忆分区：条目隐私标记优先按 agentId 为空判定共享；空内容日记/文档不输出', () => {
  const section = buildMemorySection({
    entries: [entry({ agentId: null, privacyTier: 'shared', content: '共享事实' })],
    dailyNotes: [{ date: '2026-12-29', content: '   ' }],
    documents: [doc({ id: 'd3', content: '   ' })],
    knowledgePages: [],
    query: '',
    budgetChars: 4000,
  });
  assert.ok(section.includes('- [记忆 · 共享 · '));
  assert.equal(section.includes('## 日记'), false);
  assert.equal(section.includes('## 长期记忆'), false);
});
