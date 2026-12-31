import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildExportPayload,
  buildImportPlan,
  buildImportSourceKey,
  buildPartTitle,
  chunkMarkdown,
  deriveDocumentTitle,
  ImportExistingState,
  ImportSourceFile,
  mergeChunks,
  parseFrontmatter,
  parseImportSourceKey,
  parseKnowledgePage,
} from '../../src/memory/memory-io';

function emptyExisting(): ImportExistingState {
  return {
    documentSourceKeys: new Set<string>(),
    knowledgeSourceKeys: new Set<string>(),
    dailyKeys: new Set<string>(),
    userProfileContent: null,
  };
}

test('frontmatter 解析：标量、行内数组、多行列表、引号与正文；缺失或未闭合返回 null', () => {
  const parsed = parseFrontmatter(
    [
      '---',
      'pageType: concept',
      'id: concept.demo',
      'title: "带: 冒号的标题"',
      'tags: [笔记, 财务, 笔记]',
      'status: active',
      'sourceIds:',
      '  - source.a',
      '  - source.b',
      "quote: '单引号值'",
      'updatedAt: "2026-12-15"',
      '---',
      '',
      '# 标题',
      '',
      '正文',
    ].join('\n'),
  );
  assert.ok(parsed);
  assert.equal(parsed.data.pageType, 'concept');
  assert.equal(parsed.data.title, '带: 冒号的标题');
  assert.deepEqual(parsed.data.tags, ['笔记', '财务', '笔记']);
  assert.deepEqual(parsed.data.sourceIds, ['source.a', 'source.b']);
  assert.equal(parsed.data.quote, '单引号值');
  assert.equal(parsed.data.updatedAt, '2026-12-15');
  assert.equal(parsed.body, '# 标题\n\n正文');

  assert.equal(parseFrontmatter('# 没有 frontmatter'), null);
  assert.equal(parseFrontmatter('---\npageType: concept\n没有闭合'), null);
});

test('知识页解析：字段清洗与标题兜底；缺 pageType、缺正文或无 frontmatter 返回失败原因', () => {
  const concept = parseKnowledgePage(
    'wiki/shared/concepts/demo.md',
    [
      '---',
      'pageType: concept',
      'title: 演示页面',
      'tags: [笔记, 财务, 笔记, "", 超长标签超长标签超长标签超长标签超长标签超长标签超长标签超长标签超长标签]',
      'status: active',
      'sourceIds:',
      '  - source.a',
      '  - source.a',
      '  - source.b',
      '---',
      '',
      '# 演示页面',
      '',
      '正文内容',
    ].join('\n'),
  );
  assert.equal(concept.ok, true);
  if (concept.ok) {
    assert.equal(concept.page.pageType, 'concept');
    assert.equal(concept.page.title, '演示页面');
    assert.deepEqual(concept.page.tags, ['笔记', '财务']);
    assert.equal(concept.page.status, 'active');
    assert.deepEqual(concept.page.sourceIds, ['source.a', 'source.b']);
    assert.equal(concept.page.body, '# 演示页面\n\n正文内容');
  }

  // 缺 title 用正文一级标题兜底；再缺用文件名
  const noTitle = parseKnowledgePage(
    'wiki/shared/entities/coder.md',
    '---\npageType: entity\ntags: [资料]\n---\n\n# 代码助手（coder）\n\n正文',
  );
  assert.equal(noTitle.ok, true);
  if (noTitle.ok) {
    assert.equal(noTitle.page.title, '代码助手（coder）');
    assert.equal(noTitle.page.status, 'active');
    assert.deepEqual(noTitle.page.sourceIds, []);
  }
  const fileTitle = parseKnowledgePage('wiki/shared/entities/demo.md', '---\npageType: entity\n---\n\n正文');
  assert.equal(fileTitle.ok, true);
  if (fileTitle.ok) assert.equal(fileTitle.page.title, 'demo');

  assert.deepEqual(parseKnowledgePage('wiki/shared/index.md', '# 索引\n\n内容'), {
    ok: false,
    reason: 'NO_FRONTMATTER',
  });
  assert.deepEqual(parseKnowledgePage('wiki/shared/a.md', '---\ntitle: x\n---\n\n正文'), {
    ok: false,
    reason: 'MISSING_PAGE_TYPE',
  });
  assert.deepEqual(parseKnowledgePage('wiki/shared/a.md', '---\npageType: concept\n---\n\n   '), {
    ok: false,
    reason: 'EMPTY_BODY',
  });
});

test('记忆文档分段：短文本不分段；长文本按行分段且可合并还原；超长单行硬切；标题不超上限', () => {
  assert.deepEqual(chunkMarkdown(''), []);
  assert.deepEqual(chunkMarkdown('   \n\n '), []);
  assert.deepEqual(chunkMarkdown('# 标题\n\n- 内容'), ['# 标题\n\n- 内容']);

  const lines: string[] = ['# MEMORY.md - 长期记忆'];
  for (let i = 0; i < 400; i += 1) lines.push(`- 第 ${i} 条：${'内容'.repeat(20)}`);
  const content = lines.join('\n');
  assert.ok(content.length > 18000);
  const chunks = chunkMarkdown(content);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) assert.ok(chunk.length <= 18000);
  assert.equal(mergeChunks(chunks), content);

  const longLine = 'x'.repeat(40000);
  const split = chunkMarkdown(longLine, 18000);
  assert.deepEqual(split.map((chunk) => chunk.length), [18000, 18000, 4000]);

  const baseTitle = '标'.repeat(200);
  const partTitle = buildPartTitle(baseTitle, 2, 12);
  assert.ok(partTitle.length <= 120);
  assert.ok(partTitle.endsWith('（2/12）'));
  assert.equal(buildPartTitle('短标题', 1, 1), '短标题');
  assert.equal(deriveDocumentTitle('# 一级标题\n\n正文', '兜底'), '一级标题');
  assert.equal(deriveDocumentTitle('没有标题', '长期记忆（豆沙包）'), '长期记忆（豆沙包）');
});

test('来源键：生成与解析可逆，非法分段号返回 null', () => {
  assert.equal(buildImportSourceKey('workspace/MEMORY.md', 1), 'import:openclaw:workspace/MEMORY.md');
  assert.equal(buildImportSourceKey('workspace/MEMORY.md', 2), 'import:openclaw:workspace/MEMORY.md#part-2');
  assert.deepEqual(parseImportSourceKey('import:openclaw:workspace/MEMORY.md'), {
    relPath: 'workspace/MEMORY.md',
    part: 1,
  });
  assert.deepEqual(parseImportSourceKey('import:openclaw:workspace/MEMORY.md#part-9'), {
    relPath: 'workspace/MEMORY.md',
    part: 9,
  });
  assert.equal(parseImportSourceKey('auto-fill:shared'), null);
  assert.equal(parseImportSourceKey('import:openclaw:workspace/MEMORY.md#part-1'), null);
  assert.equal(parseImportSourceKey('import:openclaw:workspace/MEMORY.md#part-x'), null);
  assert.equal(parseImportSourceKey('import:openclaw:'), null);
});

function sampleFiles(): ImportSourceFile[] {
  return [
    {
      kind: 'memory',
      relPath: 'workspace/MEMORY.md',
      content: '# MEMORY.md - 长期记忆（main）\n\n- 第一条记忆',
      agentSlug: 'main',
      agentId: 'agent-main',
      agentName: '豆沙包',
    },
    {
      kind: 'shared',
      relPath: 'shared/environment.md',
      content: '---\ntags: [笔记]\n---\n\n# 环境事实\n\n- 共享内容',
    },
    {
      kind: 'daily',
      relPath: 'workspace/memory/2026-12-28.md',
      content: '# 2026-12-28\n\n## 10:00 记录\n\n- 日记内容',
      agentSlug: 'main',
      agentId: 'agent-main',
      date: '2026-12-28',
    },
    {
      kind: 'knowledge',
      relPath: 'wiki/shared/concepts/demo.md',
      content: '---\npageType: concept\ntitle: 演示页面\ntags: [笔记]\nstatus: active\nsourceIds:\n  - source.a\n---\n\n# 演示页面\n\n正文',
    },
    {
      kind: 'user',
      relPath: 'workspace/USER.md',
      content: '# USER.md\n\n- Name: 测试用户',
    },
  ];
}

test('导入计划：文档分段、日记、知识页、用户画像与忽略项；报告计数与忽略/错误统计', () => {
  const plan = buildImportPlan(
    {
      files: sampleFiles(),
      preItems: [
        { type: 'ignored', action: 'ignore', source: 'workspace-opencode', reason: 'UNKNOWN_AGENT' },
        { type: 'error', action: 'error', source: 'workspace/bad.md', reason: 'READ_FAILED' },
      ],
      existing: emptyExisting(),
    },
    { dryRun: true },
  );

  assert.equal(plan.documents.length, 2);
  const privateDoc = plan.documents.find((doc) => doc.kind === 'memory');
  assert.ok(privateDoc);
  assert.equal(privateDoc.agentId, 'agent-main');
  assert.equal(privateDoc.title, 'MEMORY.md - 长期记忆（main）');
  assert.equal(privateDoc.sourceKey, 'import:openclaw:workspace/MEMORY.md');
  assert.equal(privateDoc.content, '# MEMORY.md - 长期记忆（main）\n\n- 第一条记忆');

  const sharedDoc = plan.documents.find((doc) => doc.kind === 'shared');
  assert.ok(sharedDoc);
  assert.equal(sharedDoc.agentId, null);
  assert.equal(sharedDoc.title, '环境事实');
  assert.equal(sharedDoc.sourceKey, 'import:openclaw:shared/environment.md');

  assert.equal(plan.dailyNotes.length, 1);
  assert.deepEqual(plan.dailyNotes[0], {
    agentId: 'agent-main',
    date: '2026-12-28',
    content: '# 2026-12-28\n\n## 10:00 记录\n\n- 日记内容',
  });

  assert.equal(plan.knowledgePages.length, 1);
  const page = plan.knowledgePages[0];
  assert.equal(page.pageType, 'concept');
  assert.equal(page.title, '演示页面');
  assert.deepEqual(page.tags, ['笔记']);
  assert.deepEqual(page.sourceIds, ['source.a']);
  assert.equal(page.sourceKey, 'import:openclaw:wiki/shared/concepts/demo.md');
  assert.equal(page.body, '# 演示页面\n\n正文');

  assert.deepEqual(plan.userProfile, { content: '# USER.md\n\n- Name: 测试用户' });

  const summary = plan.report.summary;
  assert.equal(summary.sourceFiles, 5);
  assert.equal(summary.documentsCreated, 2);
  assert.equal(summary.documentsSkipped, 0);
  assert.equal(summary.dailyNotesCreated, 1);
  assert.equal(summary.knowledgePagesCreated, 1);
  assert.equal(summary.userProfile, 'update');
  assert.equal(summary.ignored, 1);
  assert.equal(summary.errors, 1);
  assert.equal(plan.report.dryRun, true);
  assert.deepEqual(plan.report.warnings, []);
  assert.equal(plan.report.itemsTruncated, false);
  assert.equal(plan.report.items.length, 2 + 2 + 1 + 1 + 1);
});

test('导入计划：已存在跳过（文档任一段存在整文件跳过）、日记跳过、画像相同 unchanged', () => {
  const existing: ImportExistingState = {
    documentSourceKeys: new Set(['import:openclaw:workspace/MEMORY.md#part-2']),
    knowledgeSourceKeys: new Set(['import:openclaw:wiki/shared/concepts/demo.md']),
    dailyKeys: new Set(['agent-main|2026-12-28']),
    userProfileContent: '# USER.md\n\n- Name: 测试用户',
  };
  const plan = buildImportPlan({ files: sampleFiles(), preItems: [], existing }, { dryRun: false });
  assert.equal(plan.documents.length, 1); // 仅 shared 未存在
  assert.equal(plan.documents[0].kind, 'shared');
  assert.equal(plan.dailyNotes.length, 0);
  assert.equal(plan.knowledgePages.length, 0);
  assert.equal(plan.userProfile, null);
  const summary = plan.report.summary;
  assert.equal(summary.documentsSkipped, 1);
  assert.equal(summary.documentsCreated, 1);
  assert.equal(summary.dailyNotesSkipped, 1);
  assert.equal(summary.knowledgePagesSkipped, 1);
  assert.equal(summary.userProfile, 'unchanged');
  const skipItem = plan.report.items.find((item) => item.action === 'skip' && item.source === 'workspace/MEMORY.md');
  assert.ok(skipItem);
  assert.equal(skipItem.reason, 'EXISTING');
});

test('导入计划：超长日记与知识页正文截断并告警；空文件与缺助手/非法日期被忽略', () => {
  const files: ImportSourceFile[] = [
    {
      kind: 'daily',
      relPath: 'workspace/memory/2026-12-29.md',
      content: '日'.repeat(200010),
      agentSlug: 'main',
      agentId: 'agent-main',
      date: '2026-12-29',
    },
    {
      kind: 'knowledge',
      relPath: 'wiki/shared/concepts/big.md',
      content: `---\npageType: concept\ntitle: 大页面\n---\n\n${'知'.repeat(500010)}`,
    },
    { kind: 'memory', relPath: 'workspace/empty.md', content: '   ', agentId: 'agent-main' },
    { kind: 'memory', relPath: 'workspace/no-agent.md', content: '# 无助手', agentId: undefined },
    { kind: 'daily', relPath: 'workspace/memory/bad.md', content: '# x', agentId: 'agent-main', date: '2026-13-40' },
  ];
  const plan = buildImportPlan({ files, preItems: [], existing: emptyExisting() }, { dryRun: true });
  assert.equal(plan.dailyNotes.length, 1);
  assert.ok(plan.dailyNotes[0].content.length <= 200000);
  assert.equal(plan.knowledgePages.length, 1);
  assert.ok(plan.knowledgePages[0].body.length <= 500000);
  assert.equal(plan.report.warnings.length, 2);
  assert.deepEqual(plan.report.warnings.map((warning) => warning.code), ['TRUNCATED', 'TRUNCATED']);
  const reasons = plan.report.items.filter((item) => item.action === 'ignore').map((item) => item.reason);
  assert.deepEqual(reasons.sort(), ['EMPTY_FILE', 'INVALID_DATE', 'MISSING_AGENT']);
  assert.equal(plan.report.summary.ignored, 3);
});

test('导出：分段文档合并还原、日记标题补全不重复、用户画像与规则、非导入文档独立路径', () => {
  const payload = buildExportPayload(
    {
      agents: [
        { id: 'a1', slug: 'main', name: '豆沙包', rules: '规则一' },
        { id: 'a2', slug: 'coder', name: '代码助手', rules: '' },
      ],
      documents: [
        {
          id: 'd2chunk2',
          agentId: 'a1',
          kind: 'memory',
          title: 'MEMORY.md - 长期记忆（2/2）',
          content: '第二段',
          sourceKey: 'import:openclaw:workspace/MEMORY.md#part-2',
        },
        {
          id: 'd1chunk1',
          agentId: 'a1',
          kind: 'memory',
          title: 'MEMORY.md - 长期记忆（1/2）',
          content: '# MEMORY.md - 长期记忆\n\n第一段',
          sourceKey: 'import:openclaw:workspace/MEMORY.md',
        },
        {
          id: 'd3shared',
          agentId: null,
          kind: 'shared',
          title: '环境事实',
          content: '# 环境事实\n\n共享内容',
          sourceKey: 'import:openclaw:shared/environment.md',
        },
        {
          id: 'd4manual',
          agentId: 'a1',
          kind: 'memory',
          title: '手工笔记',
          content: '手工内容',
          sourceKey: null,
        },
        {
          id: 'd5autofi',
          agentId: null,
          kind: 'shared',
          title: '共享记忆（自动填充）',
          content: '## 2026-12-29\n- 事实',
          sourceKey: 'auto-fill:shared',
        },
      ],
      dailyNotes: [
        { agentId: 'a1', date: '2026-12-28', content: '# 2026-12-28\n\n- 已有标题' },
        { agentId: 'a2', date: '2026-12-29', content: '- 无标题' },
      ],
      knowledgePages: [
        {
          id: 'k1wiki01',
          pageType: 'concept',
          title: '演示页面',
          tags: ['笔记', '财务'],
          status: 'active',
          body: '# 演示页面\n\n正文',
          sourceIds: ['source.a', 'source.b'],
          sourceKey: 'import:openclaw:wiki/shared/concepts/demo.md',
          updatedAt: new Date('2026-12-15T00:00:00.000Z'),
        },
        {
          id: 'k2manual',
          pageType: 'source',
          title: '手工页',
          tags: [],
          status: 'active',
          body: '手工正文',
          sourceIds: [],
          sourceKey: null,
          updatedAt: new Date('2026-12-16T00:00:00.000Z'),
        },
      ],
      userProfile: { content: '# USER.md\n\n- Name: 测试用户' },
    },
    new Date('2026-12-30T12:00:00.000Z'),
  );

  const byPath = new Map(payload.files.map((file) => [file.path, file.content]));
  assert.equal(payload.generatedAt, '2026-12-30T12:00:00.000Z');
  assert.equal(byPath.get('workspace/MEMORY.md'), '# MEMORY.md - 长期记忆\n\n第一段\n第二段\n');
  assert.equal(byPath.get('shared/environment.md'), '# 环境事实\n\n共享内容\n');
  assert.equal(byPath.get('workspace/notes/手工笔记-d4manual.md'), '手工内容\n');
  assert.equal(byPath.get('shared/共享记忆（自动填充）-d5autofi.md'), '## 2026-12-29\n- 事实\n');
  assert.equal(byPath.get('workspace/USER.md'), '# USER.md\n\n- Name: 测试用户\n');
  assert.equal(byPath.get('workspace/AGENTS.md'), '规则一\n');
  assert.equal(byPath.has('workspace-coder/AGENTS.md'), false);

  const mainDaily = byPath.get('workspace/memory/2026-12-28.md');
  assert.equal(mainDaily, '# 2026-12-28\n\n- 已有标题\n');
  assert.equal(mainDaily?.split('# 2026-12-28').length, 2);
  assert.equal(byPath.get('workspace-coder/memory/2026-12-29.md'), '# 2026-12-29\n\n- 无标题\n');

  assert.deepEqual(payload.summary, {
    agents: 2,
    documents: 5,
    dailyNotes: 2,
    knowledgePages: 2,
    files: 10,
  });
  assert.ok(payload.files.every((file) => file.bytes === Buffer.byteLength(file.content, 'utf8')));
  assert.deepEqual(
    payload.files.map((file) => file.path),
    [...payload.files.map((file) => file.path)].sort(),
  );
});

test('导出：知识页 frontmatter 重建后可再次解析（round-trip）', () => {
  const payload = buildExportPayload(
    {
      agents: [{ id: 'a1', slug: 'main', name: '豆沙包', rules: '' }],
      documents: [],
      dailyNotes: [],
      knowledgePages: [
        {
          id: 'k1wiki01',
          pageType: 'concept',
          title: '带: 冒号的 "标题"',
          tags: ['笔记', '财务'],
          status: 'active',
          body: '# 标题\n\n正文内容',
          sourceIds: ['source.a', 'source.b'],
          sourceKey: 'import:openclaw:wiki/shared/concepts/demo.md',
          updatedAt: new Date('2026-12-15T00:00:00.000Z'),
        },
      ],
      userProfile: null,
    },
    new Date('2026-12-30T00:00:00.000Z'),
  );
  const file = payload.files.find((item) => item.path === 'wiki/shared/concepts/demo.md');
  assert.ok(file);
  assert.match(file.content, /^---\npageType: concept\nid: concept\.demo\ntitle: "带: 冒号的 \\"标题\\""\n/);
  assert.match(file.content, /tags: \["笔记", "财务"\]\nstatus: active\nsourceIds:\n  - source\.a\n  - source\.b\nupdatedAt: "2026-12-15T00:00:00.000Z"\n---\n/);
  const reparsed = parseKnowledgePage('wiki/shared/concepts/demo.md', file.content);
  assert.equal(reparsed.ok, true);
  if (reparsed.ok) {
    assert.equal(reparsed.page.pageType, 'concept');
    assert.equal(reparsed.page.title, '带: 冒号的 "标题"');
    assert.deepEqual(reparsed.page.tags, ['笔记', '财务']);
    assert.equal(reparsed.page.status, 'active');
    assert.deepEqual(reparsed.page.sourceIds, ['source.a', 'source.b']);
    assert.equal(reparsed.page.body, '# 标题\n\n正文内容');
  }
});

test('导入计划覆盖更新（overwrite=true）：文档分段更新/新增/删除多余旧分段、知识页覆盖、日记仍跳过', () => {
  const longContent = Array.from({ length: 250 }, (_, index) => `line ${index} ${'x'.repeat(80)}`).join('\n');
  assert.equal(chunkMarkdown(longContent).length, 2);
  const files: ImportSourceFile[] = [
    {
      kind: 'memory',
      relPath: 'workspace/MEMORY.md',
      content: longContent,
      agentId: 'agent-main',
      agentSlug: 'main',
      agentName: 'main',
    },
    {
      kind: 'knowledge',
      relPath: 'wiki/shared/concepts/demo.md',
      content: '---\npageType: synthesis\ntitle: 新标题\ntags: [笔记]\nstatus: draft\n---\n\n新正文',
    },
    {
      kind: 'daily',
      relPath: 'workspace/memory/2026-12-28.md',
      content: '# 2026-12-28\n\n新日记',
      agentId: 'agent-main',
      date: '2026-12-28',
    },
    { kind: 'user', relPath: 'workspace/USER.md', content: '# USER.md\n\n- Name: 新用户' },
  ];
  const existing: ImportExistingState = {
    documentSourceKeys: new Set([
      'import:openclaw:workspace/MEMORY.md',
      'import:openclaw:workspace/MEMORY.md#part-2',
      'import:openclaw:workspace/MEMORY.md#part-3',
    ]),
    documentIdBySourceKey: {
      'import:openclaw:workspace/MEMORY.md': 'doc-1',
      'import:openclaw:workspace/MEMORY.md#part-2': 'doc-2',
      'import:openclaw:workspace/MEMORY.md#part-3': 'doc-3',
    },
    knowledgeSourceKeys: new Set(['import:openclaw:wiki/shared/concepts/demo.md']),
    knowledgeIdBySourceKey: { 'import:openclaw:wiki/shared/concepts/demo.md': 'page-1' },
    dailyKeys: new Set(['agent-main|2026-12-28']),
    userProfileContent: '# USER.md\n\n- Name: 旧用户',
  };

  const plan = buildImportPlan({ files, preItems: [], existing }, { dryRun: true, overwrite: true });
  assert.equal(plan.documents.length, 0);
  assert.deepEqual(
    plan.documentsToUpdate.map((item) => item.id),
    ['doc-1', 'doc-2'],
  );
  assert.deepEqual(plan.documentsToDelete, ['doc-3']);
  assert.equal(plan.dailyNotes.length, 0);
  assert.equal(plan.knowledgePages.length, 0);
  assert.deepEqual(plan.knowledgePagesToUpdate, [
    {
      id: 'page-1',
      pageType: 'synthesis',
      title: '新标题',
      tags: ['笔记'],
      status: 'draft',
      body: '新正文',
      sourceIds: [],
    },
  ]);
  assert.deepEqual(plan.userProfile, { content: '# USER.md\n\n- Name: 新用户' });
  const summary = plan.report.summary;
  assert.equal(summary.documentsCreated, 0);
  assert.equal(summary.documentsUpdated, 2);
  assert.equal(summary.documentsDeleted, 1);
  assert.equal(summary.documentsSkipped, 0);
  assert.equal(summary.dailyNotesSkipped, 1);
  assert.equal(summary.knowledgePagesUpdated, 1);
  assert.equal(summary.knowledgePagesSkipped, 0);
  assert.equal(summary.userProfile, 'update');
  const actions = plan.report.items.map((item) => `${item.type}:${item.action}`);
  assert.ok(actions.includes('memory_document:update'));
  assert.ok(actions.includes('memory_document:delete'));
  assert.ok(actions.includes('knowledge_page:update'));
  assert.ok(actions.includes('daily_note:skip'));
  const deleteItem = plan.report.items.find((item) => item.action === 'delete');
  assert.equal(deleteItem?.reason, 'EXTRA_PART');

  // 源文件变短：已存在的多余旧分段删除；新增文件创建
  const shortPlan = buildImportPlan(
    {
      files: [
        { kind: 'memory', relPath: 'workspace/MEMORY.md', content: '# MEMORY\n\n短内容', agentId: 'agent-main' },
        { kind: 'shared', relPath: 'shared/new.md', content: '# 新共享' },
      ],
      preItems: [],
      existing: {
        documentSourceKeys: new Set([
          'import:openclaw:workspace/MEMORY.md',
          'import:openclaw:workspace/MEMORY.md#part-2',
        ]),
        documentIdBySourceKey: {
          'import:openclaw:workspace/MEMORY.md': 'doc-1',
          'import:openclaw:workspace/MEMORY.md#part-2': 'doc-2',
        },
        knowledgeSourceKeys: new Set(),
        dailyKeys: new Set(),
        userProfileContent: null,
      },
    },
    { dryRun: false, overwrite: true },
  );
  assert.deepEqual(
    shortPlan.documentsToUpdate.map((item) => item.id),
    ['doc-1'],
  );
  assert.deepEqual(shortPlan.documentsToDelete, ['doc-2']);
  assert.equal(shortPlan.documents.length, 1);
  assert.equal(shortPlan.documents[0].sourceKey, 'import:openclaw:shared/new.md');
  assert.equal(shortPlan.report.summary.documentsCreated, 1);
  assert.equal(shortPlan.report.summary.documentsUpdated, 1);
  assert.equal(shortPlan.report.summary.documentsDeleted, 1);

  // overwrite=false 或缺省：保持整文件跳过
  const defaultPlan = buildImportPlan({ files, preItems: [], existing }, { dryRun: false });
  assert.equal(defaultPlan.documentsToUpdate.length, 0);
  assert.equal(defaultPlan.documentsToDelete.length, 0);
  assert.equal(defaultPlan.knowledgePagesToUpdate.length, 0);
  assert.equal(defaultPlan.report.summary.documentsSkipped, 2);
  assert.equal(defaultPlan.report.summary.knowledgePagesSkipped, 1);

  // overwrite=true 但知识页缺少 id：跳过不更新
  const noIdPlan = buildImportPlan(
    {
      files: [files[1]],
      preItems: [],
      existing: {
        documentSourceKeys: new Set(),
        knowledgeSourceKeys: new Set(['import:openclaw:wiki/shared/concepts/demo.md']),
        dailyKeys: new Set(),
        userProfileContent: null,
      },
    },
    { dryRun: false, overwrite: true },
  );
  assert.equal(noIdPlan.knowledgePagesToUpdate.length, 0);
  assert.equal(noIdPlan.report.summary.knowledgePagesSkipped, 1);
});
