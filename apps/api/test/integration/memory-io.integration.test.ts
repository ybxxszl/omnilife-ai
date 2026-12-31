import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { ImportReport, parseKnowledgePage } from '../../src/memory/memory-io';
import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp } from './helpers';

interface ExportPayloadLike {
  generatedAt: string;
  summary: { agents: number; documents: number; dailyNotes: number; knowledgePages: number; files: number };
  files: { path: string; content: string; bytes: number }[];
}

const EMPTY_MODEL_ENV: Record<string, string> = {
  MODEL_BASE_URL: '',
  MODEL_API_KEY: '',
  MODEL_NAME: '',
  MODEL_FALLBACK_BASE_URL: '',
  MODEL_FALLBACK_API_KEY: '',
  MODEL_FALLBACK_NAME: '',
};

function mainMemoryContent(): string {
  const lines = ['# MEMORY.md - 长期记忆（main / 豆沙包）', '', '## 环境', ''];
  for (let i = 0; i < 600; i += 1) lines.push(`- 记忆条目 ${i}：${'内容'.repeat(15)}`);
  return lines.join('\n');
}

const USER_CONTENT = '# USER.md - 关于你的主人\n\n- **Name:** 测试用户\n- **Timezone:** Asia/Shanghai\n';
const SHARED_ENV_CONTENT = '---\ntags: [笔记, 资料]\nstatus: active\n---\n\n# 环境事实\n\n- 共享环境\n';
const CONCEPT_PAGE = [
  '---',
  'pageType: concept',
  'id: concept.demo',
  'title: 演示页面',
  'tags: [笔记, 财务]',
  'status: active',
  'sourceIds:',
  '  - source.a',
  'updatedAt: "2026-12-15"',
  '---',
  '',
  '# 演示页面',
  '',
  '正文内容',
  '',
].join('\n');
const ENTITY_PAGE = [
  '---',
  'pageType: entity',
  'tags: [资料]',
  'id: entity.coder',
  'sourceIds:',
  '  - source.openclaw',
  '---',
  '',
  '# 代码助手（coder）',
  '',
  '实体正文',
  '',
].join('\n');

interface Fixture {
  root: string;
  cleanup(): void;
}

function createFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnilife-import-'));
  const write = (rel: string, content: string): void => {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  };
  write('workspace/MEMORY.md', mainMemoryContent());
  write('workspace/USER.md', USER_CONTENT);
  write('workspace/memory/2026-12-28.md', '# 2026-12-28\n\n## 20:52 记录\n\n- 第一条日记\n');
  write('workspace/memory/2026-12-29.md', '# 2026-12-29（周二）今日运势 · 归档\n\n- 第二条日记\n');
  write('workspace/memory/not-a-date.md', '# 非法文件名\n');
  write('workspace/memory/last30days/hot.md', '# 子目录不导入\n');
  write('workspace/DREAMS.md', '# 梦境（不导入）\n');
  write('workspace/AGENTS.md', '# AGENTS（由种子维护）\n');
  write('workspace/chat-log/secret.md', '# 聊天记录（不导入）\n');
  write('workspace-coder/MEMORY.md', '# MEMORY.md - 长期记忆（coder）\n\n- 代码助手记忆\n');
  write('workspace-coder/USER.md', '# USER.md - coder 视角\n\n- Name: 另一个\n');
  write('workspace-coder/memory/2026-12-28.md', '# 2026-12-28\n\n- 代码助手日记\n');
  write('workspace-opencode/MEMORY.md', '# opencode\n\n- 未知助手不导入\n');
  write('shared/environment.md', SHARED_ENV_CONTENT);
  write('shared/README.md', '---\ntags: [笔记]\n---\n\n# 共享记忆目录\n');
  write('wiki/shared/concepts/demo.md', CONCEPT_PAGE);
  write('wiki/shared/entities/coder.md', ENTITY_PAGE);
  write('wiki/shared/index.md', '# Wiki Index\n');
  write('wiki/shared/concepts/note.md', '---\ntitle: 缺 pageType\n---\n\n正文\n');
  write('wiki/agents/private.md', '---\npageType: concept\ntitle: 私有 wiki\n---\n\n不导入\n');
  write('openclaw.json', '{"token":"secret"}');
  const outsideSecret = path.join(root, 'outside-secret.md');
  fs.writeFileSync(outsideSecret, '# 机密（符号链接目标）\n', 'utf8');
  fs.symlinkSync(outsideSecret, path.join(root, 'workspace', 'memory', '2026-12-30.md'));
  fs.symlinkSync(outsideSecret, path.join(root, 'shared', 'linked.md'));
  return {
    root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

async function expectError(res: Response, status: number, code: string): Promise<void> {
  assert.equal(res.status, status);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, code);
}

test('场景 1（鉴权与参数校验）：未登录 401、非法源目录 400、非法 Origin 403；dry-run 不写库', async () => {
  await resetDatabase();
  const fixture = createFixture();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    for (const [method, endpoint] of [
      ['POST', '/memory/import/dry-run'],
      ['POST', '/memory/import'],
      ['GET', '/memory/export'],
    ] as const) {
      const res = await request(ctx, method, endpoint, {
        body: method === 'POST' ? { sourceDir: fixture.root } : undefined,
      });
      await expectError(res, 401, 'UNAUTHENTICATED');
    }

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    // 非法 Origin 拒绝写请求
    const badOrigin = await request(ctx, 'POST', '/memory/import/dry-run', {
      cookie,
      origin: 'http://evil.example',
      body: { sourceDir: fixture.root },
    });
    await expectError(badOrigin, 403, 'FORBIDDEN_ORIGIN');

    // 源目录参数非法：缺失/非字符串/相对路径/空字符/不存在/是文件
    const secretFile = path.join(fixture.root, 'outside-secret.md');
    for (const body of [
      {},
      { sourceDir: 123 },
      { sourceDir: '' },
      { sourceDir: 'relative/path' },
      { sourceDir: `${fixture.root}\u0000x` },
      { sourceDir: path.join(fixture.root, 'not-exists') },
      { sourceDir: secretFile },
    ]) {
      const res = await request(ctx, 'POST', '/memory/import/dry-run', { cookie, body });
      await expectError(res, 400, 'VALIDATION_ERROR');
    }

    const res = await request(ctx, 'POST', '/memory/import/dry-run', { cookie, body: { sourceDir: fixture.root } });
    assert.equal(res.status, 200);
    const report = (await res.json()) as ImportReport;
    assert.equal(report.dryRun, true);
    assert.equal(report.sourceDir, fs.realpathSync(fixture.root));
    assert.deepEqual(report.summary, {
      sourceFiles: 12,
      documentsCreated: 5,
      documentsUpdated: 0,
      documentsDeleted: 0,
      documentsSkipped: 0,
      dailyNotesCreated: 3,
      dailyNotesSkipped: 0,
      knowledgePagesCreated: 2,
      knowledgePagesUpdated: 0,
      knowledgePagesSkipped: 0,
      userProfile: 'update',
      ignored: 14,
      errors: 0,
    });
    assert.equal(report.warnings.length, 0);
    assert.equal(report.itemsTruncated, false);

    const reasons = report.items.filter((item) => item.action === 'ignore').map((item) => `${item.source}:${item.reason}`);
    for (const expected of [
      'workspace-opencode:UNKNOWN_AGENT',
      'workspace-coder/USER.md:USER_PROFILE_MAIN_ONLY',
      'workspace/DREAMS.md:EXCLUDED_BY_POLICY',
      'workspace/AGENTS.md:OUT_OF_SCOPE',
      'workspace/chat-log:OUT_OF_SCOPE',
      'workspace/memory/not-a-date.md:UNSUPPORTED_FILE',
      'workspace/memory/last30days:UNSUPPORTED_DIR',
      'workspace/memory/2026-12-30.md:SYMLINK_SKIPPED',
      'shared/linked.md:SYMLINK_SKIPPED',
      'wiki/shared/index.md:NOT_KNOWLEDGE_PAGE',
      'wiki/shared/concepts/note.md:MISSING_PAGE_TYPE',
      'wiki/agents:OUT_OF_SCOPE',
      'openclaw.json:OUT_OF_SCOPE',
    ]) {
      assert.ok(reasons.includes(expected), `缺少忽略项 ${expected}`);
    }

    // dry-run 不写任何表
    assert.equal(await ctx.prisma.memoryDocument.count(), 0);
    assert.equal(await ctx.prisma.dailyNote.count(), 0);
    assert.equal(await ctx.prisma.knowledgePage.count(), 0);
    const profile = await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'personal' } });
    assert.notEqual(profile.content, USER_CONTENT.trim());
  } finally {
    await ctx.close();
    fixture.cleanup();
  }
});

test('场景 2（导入执行与幂等）：四表落库正确、白名单外内容不入库、重复导入不覆盖人工修改', async () => {
  await resetDatabase();
  const fixture = createFixture();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const agents = await ctx.prisma.agent.findMany({ where: { workspaceId: 'personal' } });
    const agentId = (slug: string): string => {
      const agent = agents.find((item) => item.slug === slug);
      if (!agent) throw new Error(`缺少助手 ${slug}`);
      return agent.id;
    };

    const res = await request(ctx, 'POST', '/memory/import', { cookie, body: { sourceDir: fixture.root } });
    assert.equal(res.status, 200);
    const report = (await res.json()) as ImportReport;
    assert.equal(report.dryRun, false);
    assert.equal(report.summary.documentsCreated, 5);
    assert.equal(report.summary.dailyNotesCreated, 3);
    assert.equal(report.summary.knowledgePagesCreated, 2);
    assert.equal(report.summary.userProfile, 'update');
    assert.equal(report.summary.ignored, 14);

    // 记忆文档：main MEMORY.md 分 2 段，coder 1 段，共享 2 篇
    const documents = await ctx.prisma.memoryDocument.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(documents.length, 5);
    const mainChunks = documents
      .filter((doc) => doc.sourceKey?.startsWith('import:openclaw:workspace/MEMORY.md'))
      .sort((a, b) => (a.sourceKey ?? '').localeCompare(b.sourceKey ?? ''));
    assert.equal(mainChunks.length, 2);
    assert.equal(mainChunks[0].agentId, agentId('main'));
    assert.equal(mainChunks[0].kind, 'memory');
    assert.equal(mainChunks[0].sourceKey, 'import:openclaw:workspace/MEMORY.md');
    assert.equal(mainChunks[0].title, 'MEMORY.md - 长期记忆（main / 豆沙包）（1/2）');
    assert.equal(mainChunks[1].sourceKey, 'import:openclaw:workspace/MEMORY.md#part-2');
    assert.equal(mainChunks[1].title, 'MEMORY.md - 长期记忆（main / 豆沙包）（2/2）');
    assert.ok(mainChunks[0].content.length <= 18000);
    assert.ok(mainChunks[1].content.length <= 18000);
    assert.equal(mainChunks.map((doc) => doc.content).join('\n'), mainMemoryContent().trim());

    const coderDoc = documents.find((doc) => doc.sourceKey === 'import:openclaw:workspace-coder/MEMORY.md');
    assert.ok(coderDoc);
    assert.equal(coderDoc.agentId, agentId('coder'));
    assert.equal(coderDoc.title, 'MEMORY.md - 长期记忆（coder）');

    const sharedDocs = documents.filter((doc) => doc.kind === 'shared');
    assert.equal(sharedDocs.length, 2);
    assert.equal(sharedDocs.every((doc) => doc.agentId === null), true);
    const envDoc = sharedDocs.find((doc) => doc.sourceKey === 'import:openclaw:shared/environment.md');
    assert.ok(envDoc);
    assert.equal(envDoc.title, '环境事实');
    assert.equal(envDoc.content, SHARED_ENV_CONTENT.trim());

    // 每日日记：main 2 篇 + coder 1 篇
    const notes = await ctx.prisma.dailyNote.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(notes.length, 3);
    const mainNote = notes.find((note) => note.agentId === agentId('main') && note.date === '2026-12-29');
    assert.ok(mainNote);
    assert.equal(mainNote.content, '# 2026-12-29（周二）今日运势 · 归档\n\n- 第二条日记');
    const coderNote = notes.find((note) => note.agentId === agentId('coder'));
    assert.equal(coderNote?.date, '2026-12-28');

    // 知识库页面：frontmatter 字段与正文
    const pages = await ctx.prisma.knowledgePage.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(pages.length, 2);
    const concept = pages.find((page) => page.sourceKey === 'import:openclaw:wiki/shared/concepts/demo.md');
    assert.ok(concept);
    assert.equal(concept.pageType, 'concept');
    assert.equal(concept.title, '演示页面');
    assert.deepEqual(concept.tags, ['笔记', '财务']);
    assert.equal(concept.status, 'active');
    assert.deepEqual(concept.sourceIds, ['source.a']);
    assert.equal(concept.body, '# 演示页面\n\n正文内容');
    const entity = pages.find((page) => page.sourceKey === 'import:openclaw:wiki/shared/entities/coder.md');
    assert.ok(entity);
    assert.equal(entity.pageType, 'entity');
    assert.equal(entity.title, '代码助手（coder）');
    assert.deepEqual(entity.tags, ['资料']);
    assert.deepEqual(entity.sourceIds, ['source.openclaw']);

    // 用户画像：main 的 USER.md
    const profile = await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'personal' } });
    assert.equal(profile.content, USER_CONTENT.trim());

    // 白名单外内容未入库（DREAMS / 未知助手 / 符号链接目标 / 私有 wiki / 聊天记录）
    const allText = [
      ...documents.map((doc) => doc.content),
      ...notes.map((note) => note.content),
      ...pages.map((page) => `${page.title}\n${page.body}`),
      profile.content,
    ].join('\n');
    for (const forbidden of ['梦境', '未知助手不导入', '机密', '私有 wiki', '聊天记录', '非法文件名']) {
      assert.equal(allText.includes(forbidden), false, `不应导入：${forbidden}`);
    }

    // 重复 dry-run：全部已存在
    const dry = await request(ctx, 'POST', '/memory/import/dry-run', { cookie, body: { sourceDir: fixture.root } });
    assert.equal(dry.status, 200);
    const dryReport = (await dry.json()) as ImportReport;
    assert.equal(dryReport.summary.documentsCreated, 0);
    assert.equal(dryReport.summary.documentsSkipped, 5);
    assert.equal(dryReport.summary.dailyNotesCreated, 0);
    assert.equal(dryReport.summary.dailyNotesSkipped, 3);
    assert.equal(dryReport.summary.knowledgePagesCreated, 0);
    assert.equal(dryReport.summary.knowledgePagesSkipped, 2);
    assert.equal(dryReport.summary.userProfile, 'unchanged');

    // 人工修改文档与日记后再次执行：不覆盖、不新增
    await ctx.prisma.memoryDocument.update({
      where: { id: mainChunks[0].id },
      data: { content: '人工改写后的记忆' },
    });
    await ctx.prisma.dailyNote.update({
      where: { id: mainNote.id },
      data: { content: '人工追加的日记' },
    });
    const rerun = await request(ctx, 'POST', '/memory/import', { cookie, body: { sourceDir: fixture.root } });
    assert.equal(rerun.status, 200);
    const rerunReport = (await rerun.json()) as ImportReport;
    assert.equal(rerunReport.summary.documentsCreated, 0);
    assert.equal(rerunReport.summary.dailyNotesCreated, 0);
    assert.equal(rerunReport.summary.knowledgePagesCreated, 0);
    assert.equal(await ctx.prisma.memoryDocument.count(), 5);
    assert.equal(await ctx.prisma.dailyNote.count(), 3);
    assert.equal(await ctx.prisma.knowledgePage.count(), 2);
    assert.equal((await ctx.prisma.memoryDocument.findUniqueOrThrow({ where: { id: mainChunks[0].id } })).content, '人工改写后的记忆');
    assert.equal((await ctx.prisma.dailyNote.findUniqueOrThrow({ where: { id: mainNote.id } })).content, '人工追加的日记');
  } finally {
    await ctx.close();
    fixture.cleanup();
  }
});

test('场景 3（导出重建）：目录布局、分段合并、日记标题补全、知识页 frontmatter 可再解析、导出不改库', async () => {
  await resetDatabase();
  const fixture = createFixture();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const imported = await request(ctx, 'POST', '/memory/import', { cookie, body: { sourceDir: fixture.root } });
    assert.equal(imported.status, 200);

    // 通过既有 API 追加一条无标题的当日日记（验证导出补 `# 日期`）
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    const appended = await request(ctx, 'POST', '/memory/daily-notes/append', {
      cookie,
      body: { agentId: main.id, date: '2026-12-30', content: '新追加日记' },
    });
    assert.equal(appended.status, 201);

    const before = {
      documents: await ctx.prisma.memoryDocument.count(),
      notes: await ctx.prisma.dailyNote.count(),
      pages: await ctx.prisma.knowledgePage.count(),
      updatedAt: (await ctx.prisma.memoryDocument.findFirstOrThrow({ where: { sourceKey: 'import:openclaw:shared/environment.md' } })).updatedAt.toISOString(),
    };

    const res = await request(ctx, 'GET', '/memory/export', { cookie });
    assert.equal(res.status, 200);
    const payload = (await res.json()) as ExportPayloadLike;
    assert.ok(!Number.isNaN(Date.parse(payload.generatedAt)));
    const byPath = new Map(payload.files.map((file) => [file.path, file.content]));

    // 分段记忆文档合并还原
    assert.equal(byPath.get('workspace/MEMORY.md'), `${mainMemoryContent().trim()}\n`);
    assert.equal(byPath.get('workspace-coder/MEMORY.md'), '# MEMORY.md - 长期记忆（coder）\n\n- 代码助手记忆\n');
    // 共享文档与用户画像、助手规则
    assert.equal(byPath.get('shared/environment.md'), `${SHARED_ENV_CONTENT.trim()}\n`);
    assert.equal(byPath.get('shared/README.md'), '---\ntags: [笔记]\n---\n\n# 共享记忆目录\n');
    assert.equal(byPath.get('workspace/USER.md'), `${USER_CONTENT.trim()}\n`);
    assert.ok((byPath.get('workspace/AGENTS.md') ?? '').trim().length > 0);
    assert.ok((byPath.get('workspace-coder/AGENTS.md') ?? '').trim().length > 0);

    // 每日日记：已有标题不重复；无标题补 `# 日期`
    assert.equal(byPath.get('workspace/memory/2026-12-28.md'), '# 2026-12-28\n\n## 20:52 记录\n\n- 第一条日记\n');
    assert.equal(byPath.get('workspace/memory/2026-12-29.md'), '# 2026-12-29（周二）今日运势 · 归档\n\n- 第二条日记\n');
    assert.equal(byPath.get('workspace-coder/memory/2026-12-28.md'), '# 2026-12-28\n\n- 代码助手日记\n');
    const appendedFile = byPath.get('workspace/memory/2026-12-30.md') ?? '';
    assert.ok(appendedFile.startsWith('# 2026-12-30\n\n### '));
    assert.ok(appendedFile.includes('新追加日记'));

    // 知识库页面 frontmatter 重建且可再次解析
    const conceptFile = byPath.get('wiki/shared/concepts/demo.md');
    assert.ok(conceptFile);
    const concept = parseKnowledgePage('wiki/shared/concepts/demo.md', conceptFile);
    assert.equal(concept.ok, true);
    if (concept.ok) {
      assert.equal(concept.page.pageType, 'concept');
      assert.equal(concept.page.title, '演示页面');
      assert.deepEqual(concept.page.tags, ['笔记', '财务']);
      assert.equal(concept.page.status, 'active');
      assert.deepEqual(concept.page.sourceIds, ['source.a']);
      assert.equal(concept.page.body, '# 演示页面\n\n正文内容');
    }
    assert.match(conceptFile, /^---\npageType: concept\nid: concept\.demo\ntitle: "演示页面"\n/);
    const entityFile = byPath.get('wiki/shared/entities/coder.md');
    assert.ok(entityFile);
    const entity = parseKnowledgePage('wiki/shared/entities/coder.md', entityFile);
    assert.equal(entity.ok, true);
    if (entity.ok) {
      assert.equal(entity.page.pageType, 'entity');
      assert.equal(entity.page.title, '代码助手（coder）');
      assert.deepEqual(entity.page.sourceIds, ['source.openclaw']);
      assert.equal(entity.page.body, '# 代码助手（coder）\n\n实体正文');
    }

    // 不导出被忽略的文件
    assert.equal(byPath.has('workspace/DREAMS.md'), false);
    assert.equal(byPath.has('workspace/opencode.md'), false);
    assert.equal(byPath.has('shared/linked.md'), false);
    assert.equal(byPath.has('wiki/shared/index.md'), false);

    // 导出不改变数据库
    const after = {
      documents: await ctx.prisma.memoryDocument.count(),
      notes: await ctx.prisma.dailyNote.count(),
      pages: await ctx.prisma.knowledgePage.count(),
      updatedAt: (await ctx.prisma.memoryDocument.findFirstOrThrow({ where: { sourceKey: 'import:openclaw:shared/environment.md' } })).updatedAt.toISOString(),
    };
    assert.deepEqual(after, before);

    // 导出文件再次导入应全部跳过（同一空间）
    const reimportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnilife-reexport-'));
    try {
      for (const file of payload.files) {
        const abs = path.join(reimportDir, ...file.path.split('/'));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, file.content, 'utf8');
      }
      const dry = await request(ctx, 'POST', '/memory/import/dry-run', { cookie, body: { sourceDir: reimportDir } });
      assert.equal(dry.status, 200);
      const dryReport = (await dry.json()) as ImportReport;
      assert.equal(dryReport.summary.documentsCreated, 0);
      assert.equal(dryReport.summary.dailyNotesCreated, 0);
      assert.equal(dryReport.summary.knowledgePagesCreated, 0);
      assert.equal(dryReport.summary.userProfile, 'unchanged');
    } finally {
      fs.rmSync(reimportDir, { recursive: true, force: true });
    }
  } finally {
    await ctx.close();
    fixture.cleanup();
  }
});

test('场景 4（空间隔离）：导入只写当前空间、导出只含当前空间；他空间同名助手与数据不受影响', async () => {
  await resetDatabase();
  const fixture = createFixture();
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const personalMain = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });

    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherMain = await ctx.prisma.agent.create({
      data: {
        workspaceId: 'other',
        slug: 'main',
        name: '别人的助手',
        emoji: '🤖',
        theme: '别处',
        isDefault: true,
        sortOrder: 0,
      },
    });
    const otherDoc = await ctx.prisma.memoryDocument.create({
      data: {
        workspaceId: 'other',
        agentId: otherMain.id,
        kind: 'memory',
        title: '他空间文档',
        content: '他空间文档内容',
        sourceKey: 'import:openclaw:workspace/MEMORY.md',
      },
    });
    await ctx.prisma.dailyNote.create({
      data: { workspaceId: 'other', agentId: otherMain.id, date: '2025-01-01', content: '他空间日记' },
    });
    await ctx.prisma.knowledgePage.create({
      data: {
        workspaceId: 'other',
        pageType: 'concept',
        title: '他空间知识页',
        body: '他空间知识正文',
        sourceKey: 'import:openclaw:wiki/shared/concepts/demo.md',
      },
    });

    const imported = await request(ctx, 'POST', '/memory/import', { cookie, body: { sourceDir: fixture.root } });
    assert.equal(imported.status, 200);
    const report = (await imported.json()) as ImportReport;
    assert.equal(report.summary.documentsCreated, 5);

    // 导入只写 personal，且使用 personal 的助手 id
    const personalDocs = await ctx.prisma.memoryDocument.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(personalDocs.length, 5);
    assert.equal(personalDocs.every((doc) => doc.workspaceId === 'personal'), true);
    const importedMainDoc = personalDocs.find((doc) => doc.sourceKey === 'import:openclaw:workspace/MEMORY.md');
    assert.equal(importedMainDoc?.agentId, personalMain.id);
    assert.equal(importedMainDoc?.agentId === otherMain.id, false);

    // 他空间数据原样保留
    const otherDocs = await ctx.prisma.memoryDocument.findMany({ where: { workspaceId: 'other' } });
    assert.equal(otherDocs.length, 1);
    assert.equal(otherDocs[0].id, otherDoc.id);
    assert.equal(otherDocs[0].content, '他空间文档内容');
    assert.equal(await ctx.prisma.dailyNote.count({ where: { workspaceId: 'other' } }), 1);
    assert.equal(await ctx.prisma.knowledgePage.count({ where: { workspaceId: 'other' } }), 1);

    // 导出只含 personal
    const exported = await request(ctx, 'GET', '/memory/export', { cookie });
    assert.equal(exported.status, 200);
    const payload = (await exported.json()) as ExportPayloadLike;
    const allContent = payload.files.map((file) => file.content).join('\n');
    assert.equal(allContent.includes('他空间文档内容'), false);
    assert.equal(allContent.includes('他空间日记'), false);
    assert.equal(allContent.includes('他空间知识正文'), false);
    assert.equal(payload.files.some((file) => file.path.includes('2025-01-01')), false);
    assert.equal(payload.files.some((file) => file.path === 'workspace/memory/2025-01-01.md'), false);
  } finally {
    await ctx.close();
    fixture.cleanup();
  }
});

test('场景 3（覆盖更新 overwrite）：分段更新/删除多余旧分段/新增、知识页覆盖、日记仍跳过、overwrite 非法 400', async () => {
  await resetDatabase();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnilife-overwrite-'));
  const write = (rel: string, content: string): void => {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  };
  const page = (title: string, body: string, tags: string): string =>
    ['---', 'pageType: concept', `title: ${title}`, `tags: [${tags}]`, 'status: active', '---', '', `# ${title}`, '', body, ''].join('\n');
  write('workspace/MEMORY.md', '# MEMORY.md - 长期记忆\n\n## 环境\n\n- 旧记忆内容\n');
  write('workspace/USER.md', '# USER.md\n\n- 名字：旧画像\n');
  write('workspace/memory/2026-12-28.md', '# 2026-12-28\n\n- 旧日记\n');
  write('wiki/shared/concepts/demo.md', page('旧标题', '旧正文', '旧标签'));
  const ctx = await startTestApp(EMPTY_MODEL_ENV);
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });

    // 首次导入（缺省 overwrite=false）
    let res = await request(ctx, 'POST', '/memory/import', { cookie, body: { sourceDir: root } });
    assert.equal(res.status, 200);
    const first = (await res.json()) as ImportReport;
    assert.equal(first.summary.documentsCreated, 1);
    assert.equal(first.summary.documentsUpdated, 0);
    assert.equal(first.summary.documentsDeleted, 0);
    assert.equal(first.summary.knowledgePagesCreated, 1);
    assert.equal(first.summary.knowledgePagesUpdated, 0);
    assert.equal(first.summary.dailyNotesCreated, 1);
    assert.equal(first.summary.userProfile, 'update');

    const mainDoc = await ctx.prisma.memoryDocument.findFirstOrThrow({
      where: { workspaceId: 'personal', sourceKey: 'import:openclaw:workspace/MEMORY.md' },
    });
    const pageRow = await ctx.prisma.knowledgePage.findFirstOrThrow({ where: { workspaceId: 'personal' } });
    const noteRow = await ctx.prisma.dailyNote.findFirstOrThrow({ where: { workspaceId: 'personal' } });

    // 模拟人工修改 + 源文件变短后残留的多余旧分段
    await ctx.prisma.memoryDocument.update({ where: { id: mainDoc.id }, data: { content: '人工改写记忆' } });
    const extraPart = await ctx.prisma.memoryDocument.create({
      data: {
        workspaceId: 'personal',
        agentId: main.id,
        kind: 'memory',
        title: 'MEMORY.md - 长期记忆（2/2）',
        content: '旧第二段',
        sourceKey: 'import:openclaw:workspace/MEMORY.md#part-2',
      },
    });
    await ctx.prisma.knowledgePage.update({
      where: { id: pageRow.id },
      data: { title: '人工改过的标题', body: '人工改过的正文' },
    });
    await ctx.prisma.dailyNote.update({ where: { id: noteRow.id }, data: { content: '人工修改的日记' } });
    await ctx.prisma.userProfile.update({ where: { workspaceId: 'personal' }, data: { content: '人工修改的画像' } });

    // 源文件更新：记忆文档、知识页、画像变化，日记变化（仍只增不改），新增共享文档
    write('workspace/MEMORY.md', '# MEMORY.md - 长期记忆\n\n## 环境\n\n- 新记忆内容\n');
    write('workspace/USER.md', '# USER.md\n\n- 名字：新画像\n');
    write('workspace/memory/2026-12-28.md', '# 2026-12-28\n\n- 新日记\n');
    write('wiki/shared/concepts/demo.md', page('新标题', '新正文', '新标签'));
    write('shared/new.md', '---\ntags: [共享]\n---\n\n# 共享新文档\n\n- 新共享内容\n');

    // overwrite 非布尔 400（dry-run 与执行）
    for (const overwrite of ['true', 1, null, []]) {
      res = await request(ctx, 'POST', '/memory/import/dry-run', { cookie, body: { sourceDir: root, overwrite } });
      await expectError(res, 400, 'VALIDATION_ERROR');
      res = await request(ctx, 'POST', '/memory/import', { cookie, body: { sourceDir: root, overwrite } });
      await expectError(res, 400, 'VALIDATION_ERROR');
    }

    // dry-run overwrite=true：报告含 update/delete/create 且不写库
    res = await request(ctx, 'POST', '/memory/import/dry-run', {
      cookie,
      body: { sourceDir: root, overwrite: true },
    });
    assert.equal(res.status, 200);
    const dry = (await res.json()) as ImportReport;
    assert.equal(dry.dryRun, true);
    assert.equal(dry.summary.sourceFiles, 5);
    assert.equal(dry.summary.documentsCreated, 1);
    assert.equal(dry.summary.documentsUpdated, 1);
    assert.equal(dry.summary.documentsDeleted, 1);
    assert.equal(dry.summary.documentsSkipped, 0);
    assert.equal(dry.summary.dailyNotesCreated, 0);
    assert.equal(dry.summary.dailyNotesSkipped, 1);
    assert.equal(dry.summary.knowledgePagesCreated, 0);
    assert.equal(dry.summary.knowledgePagesUpdated, 1);
    assert.equal(dry.summary.knowledgePagesSkipped, 0);
    assert.equal(dry.summary.userProfile, 'update');
    const dryDelete = dry.items.find((item) => item.action === 'delete');
    assert.equal(dryDelete?.type, 'memory_document');
    assert.equal(dryDelete?.reason, 'EXTRA_PART');
    assert.equal(dry.items.some((item) => item.action === 'update' && item.type === 'memory_document'), true);
    assert.equal(dry.items.some((item) => item.action === 'update' && item.type === 'knowledge_page'), true);
    assert.equal(dry.items.some((item) => item.action === 'skip' && item.type === 'daily_note'), true);
    assert.equal(dry.items.some((item) => item.action === 'create' && item.type === 'memory_document'), true);

    // dry-run 不写库
    assert.equal(
      (await ctx.prisma.memoryDocument.findUniqueOrThrow({ where: { id: mainDoc.id } })).content,
      '人工改写记忆',
    );
    assert.equal(await ctx.prisma.memoryDocument.count({ where: { workspaceId: 'personal' } }), 2);
    assert.equal((await ctx.prisma.knowledgePage.findUniqueOrThrow({ where: { id: pageRow.id } })).title, '人工改过的标题');
    assert.equal((await ctx.prisma.dailyNote.findUniqueOrThrow({ where: { id: noteRow.id } })).content, '人工修改的日记');
    assert.equal(
      (await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'personal' } })).content,
      '人工修改的画像',
    );

    // 执行 overwrite=true
    res = await request(ctx, 'POST', '/memory/import', { cookie, body: { sourceDir: root, overwrite: true } });
    assert.equal(res.status, 200);
    const report = (await res.json()) as ImportReport;
    assert.equal(report.dryRun, false);
    assert.equal(report.summary.documentsCreated, 1);
    assert.equal(report.summary.documentsUpdated, 1);
    assert.equal(report.summary.documentsDeleted, 1);
    assert.equal(report.summary.knowledgePagesUpdated, 1);
    assert.equal(report.summary.dailyNotesSkipped, 1);
    assert.equal(report.summary.userProfile, 'update');

    // 分段更新、多余旧分段删除、新共享文档创建
    const updatedDoc = await ctx.prisma.memoryDocument.findUniqueOrThrow({ where: { id: mainDoc.id } });
    assert.equal(updatedDoc.content, '# MEMORY.md - 长期记忆\n\n## 环境\n\n- 新记忆内容');
    assert.equal(await ctx.prisma.memoryDocument.findUnique({ where: { id: extraPart.id } }), null);
    const sharedNew = await ctx.prisma.memoryDocument.findFirst({
      where: { workspaceId: 'personal', sourceKey: 'import:openclaw:shared/new.md' },
    });
    assert.ok(sharedNew);
    assert.equal(sharedNew.kind, 'shared');
    assert.equal(sharedNew.agentId, null);
    assert.equal(sharedNew.content, '---\ntags: [共享]\n---\n\n# 共享新文档\n\n- 新共享内容');
    assert.equal(await ctx.prisma.memoryDocument.count({ where: { workspaceId: 'personal' } }), 2);

    // 知识页覆盖更新
    const updatedPage = await ctx.prisma.knowledgePage.findUniqueOrThrow({ where: { id: pageRow.id } });
    assert.equal(updatedPage.title, '新标题');
    assert.deepEqual(updatedPage.tags, ['新标签']);
    assert.equal(updatedPage.body, '# 新标题\n\n新正文');

    // 每日日记仍只增不改
    const keptNote = await ctx.prisma.dailyNote.findUniqueOrThrow({ where: { id: noteRow.id } });
    assert.equal(keptNote.content, '人工修改的日记');
    assert.equal(await ctx.prisma.dailyNote.count({ where: { workspaceId: 'personal' } }), 1);

    // 用户画像已覆盖
    assert.equal(
      (await ctx.prisma.userProfile.findUniqueOrThrow({ where: { workspaceId: 'personal' } })).content,
      '# USER.md\n\n- 名字：新画像',
    );

    // overwrite 缺省 / false 仍跳过，不覆盖人工修改
    await ctx.prisma.memoryDocument.update({ where: { id: mainDoc.id }, data: { content: '人工再改' } });
    res = await request(ctx, 'POST', '/memory/import', { cookie, body: { sourceDir: root, overwrite: false } });
    assert.equal(res.status, 200);
    const skipped = (await res.json()) as ImportReport;
    assert.equal(skipped.summary.documentsCreated, 0);
    assert.equal(skipped.summary.documentsUpdated, 0);
    assert.equal(skipped.summary.documentsDeleted, 0);
    assert.equal(skipped.summary.documentsSkipped, 2);
    assert.equal(skipped.summary.knowledgePagesUpdated, 0);
    assert.equal(skipped.summary.knowledgePagesSkipped, 1);
    assert.equal(skipped.summary.dailyNotesSkipped, 1);
    assert.equal(
      (await ctx.prisma.memoryDocument.findUniqueOrThrow({ where: { id: mainDoc.id } })).content,
      '人工再改',
    );
  } finally {
    await ctx.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
