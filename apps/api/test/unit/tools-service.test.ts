import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatAbortedError } from '../../src/chat/upstream';
import { loadConfig } from '../../src/config';
import { MemoryService } from '../../src/memory/memory.service';
import { PrismaService } from '../../src/prisma.service';
import { ToolsService } from '../../src/tools/tools.service';
import { TOOL_RESULT_MAX_CHARS } from '../../src/tools/tools-retrieval';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test',
  APP_ORIGIN: 'http://localhost:3000',
} as NodeJS.ProcessEnv;

interface FakeSkill {
  id: string;
  workspaceId: string;
  agentId: string | null;
  slug: string;
  name: string;
  description: string;
  content: string;
  attachments: string[];
  enabled: boolean;
}

interface FakeEntry {
  id: string;
  agentId: string | null;
  content: string;
  tags: string[];
  privacyTier: 'private' | 'shared';
  updatedAt: Date;
}

interface FakePage {
  id: string;
  title: string;
  pageType: string;
  tags: string[];
  body: string;
  updatedAt: Date;
}

interface FakeAgent {
  id: string;
  workspaceId: string;
  toolPolicy: unknown;
}

function createFakePrisma(
  options: {
    skills?: FakeSkill[];
    entries?: FakeEntry[];
    pages?: FakePage[];
    failSkill?: boolean;
    agents?: FakeAgent[];
  } = {},
) {
  const calls: {
    skillWhere?: Record<string, unknown>;
    entryWhere?: Record<string, unknown>;
    pageWhere?: Record<string, unknown>;
    entryCreate?: Record<string, unknown>;
  } = {};
  const agents = options.agents ?? [];
  const prisma = {
    skill: {
      findMany: async (args: { where: { workspaceId: string; slug: string; enabled: boolean; OR: { agentId: string | null }[] } }) => {
        calls.skillWhere = args.where as unknown as Record<string, unknown>;
        if (options.failSkill) throw new Error('boom secret db detail');
        const agentIds = args.where.OR.map((item) => item.agentId);
        return (options.skills ?? []).filter(
          (skill) =>
            skill.workspaceId === args.where.workspaceId &&
            skill.slug === args.where.slug &&
            skill.enabled === args.where.enabled &&
            agentIds.includes(skill.agentId),
        );
      },
    },
    memoryEntry: {
      findMany: async (args: { where: Record<string, unknown> }) => {
        calls.entryWhere = args.where;
        return options.entries ?? [];
      },
      create: async (args: { data: Record<string, unknown> }) => {
        calls.entryCreate = args.data;
        return { id: 'entry-1', ...args.data };
      },
    },
    knowledgePage: {
      findMany: async (args: { where: Record<string, unknown> }) => {
        calls.pageWhere = args.where;
        return options.pages ?? [];
      },
    },
    agent: {
      findFirst: async (args: { where: { id: string; workspaceId: string } }) =>
        agents.find((agent) => agent.id === args.where.id && agent.workspaceId === args.where.workspaceId) ?? null,
      update: async (args: { where: { id: string }; data: { toolPolicy: unknown } }) => {
        const target = agents.find((agent) => agent.id === args.where.id);
        if (!target) throw new Error('missing');
        target.toolPolicy = args.data.toolPolicy;
        return target;
      },
    },
  };
  return { prisma: prisma as unknown as PrismaService, calls };
}

function createFakeMemory() {
  const calls: { appendDailyNote?: { workspaceId: string; body: Record<string, unknown> } } = {};
  const memory = {
    appendDailyNote: async (workspaceId: string, body: Record<string, unknown>) => {
      calls.appendDailyNote = { workspaceId, body };
      return { note: { id: 'note-1', date: '2026-12-31', content: `### 10:00\n${String(body.content)}` } };
    },
  };
  return { memory: memory as unknown as MemoryService, calls };
}

function service(
  prisma: PrismaService,
  env: Record<string, string> = {},
  memory?: MemoryService,
): ToolsService {
  return new ToolsService(prisma, loadConfig({ ...BASE_ENV, ...env }), memory ?? createFakeMemory().memory);
}

const MAIN = 'agent-main';

function skill(overrides: Partial<FakeSkill> & { id: string }): FakeSkill {
  return {
    workspaceId: 'personal',
    agentId: null,
    slug: 'alpha',
    name: '技能 Alpha',
    description: '描述 Alpha',
    content: '全局正文',
    attachments: [],
    enabled: true,
    ...overrides,
  };
}

test('listTools：返回已注册工具与 enabled 开关，不含密钥或上游配置', () => {
  const { prisma } = createFakePrisma();
  const disabled = service(prisma).listTools();
  assert.equal(disabled.enabled, false);
  assert.deepEqual(
    disabled.tools.map((tool) => tool.name),
    ['read_skill', 'search_memory', 'get_current_time', 'save_memory', 'append_daily_note'],
  );
  assert.deepEqual(
    disabled.tools.map((tool) => tool.kind),
    ['read', 'read', 'read', 'write', 'write'],
  );
  const text = JSON.stringify(disabled);
  assert.equal(text.includes('sk-'), false);
  assert.equal(service(prisma, { TOOLS_ENABLED: 'true' }).listTools().enabled, true);
});

test('工具策略：默认策略与生效工具名；更新合并 allow/deny 并写回 Agent.toolPolicy', async () => {
  const agent: FakeAgent = { id: MAIN, workspaceId: 'personal', toolPolicy: null };
  const { prisma } = createFakePrisma({ agents: [agent] });
  const tools = service(prisma);
  const initial = await tools.getToolPolicy('personal', MAIN);
  assert.deepEqual(initial.toolPolicy, { allow: null, deny: [] });
  assert.deepEqual(initial.tools, ['read_skill', 'search_memory', 'get_current_time']);

  const denied = await tools.updateToolPolicy('personal', MAIN, { deny: ['search_memory'] });
  assert.deepEqual(denied.toolPolicy, { allow: null, deny: ['search_memory'] });
  assert.deepEqual(denied.tools, ['read_skill', 'get_current_time']);
  assert.deepEqual(agent.toolPolicy, { allow: null, deny: ['search_memory'] });

  // 部分更新保留未提供的字段
  const allowed = await tools.updateToolPolicy('personal', MAIN, { allow: ['read_skill'] });
  assert.deepEqual(allowed.toolPolicy, { allow: ['read_skill'], deny: ['search_memory'] });
  assert.deepEqual(allowed.tools, ['read_skill']);

  // allow: null 恢复默认策略
  const reset = await tools.updateToolPolicy('personal', MAIN, { allow: null, deny: [] });
  assert.deepEqual(reset.toolPolicy, { allow: null, deny: [] });
  assert.deepEqual(reset.tools, ['read_skill', 'search_memory', 'get_current_time']);

  // 不存在或他空间 → 404；非法入参 → 400
  await assert.rejects(tools.getToolPolicy('personal', 'missing'), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 404;
  });
  await assert.rejects(tools.getToolPolicy('other', MAIN), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 404;
  });
  await assert.rejects(tools.updateToolPolicy('personal', MAIN, {}), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 400;
  });
  await assert.rejects(tools.updateToolPolicy('personal', MAIN, { allow: ['Bad Name'] }), (error: unknown) => {
    return (error as { getStatus?: () => number }).getStatus?.() === 400;
  });
});

test('resolveAvailableTools：按助手策略过滤；助手缺失时回退默认策略', async () => {
  const { prisma } = createFakePrisma({
    agents: [{ id: MAIN, workspaceId: 'personal', toolPolicy: { allow: ['get_current_time'], deny: [] } }],
  });
  const tools = service(prisma);
  assert.deepEqual(
    (await tools.resolveAvailableTools('personal', MAIN)).map((tool) => tool.name),
    ['get_current_time'],
  );
  assert.deepEqual(
    (await tools.resolveAvailableTools('personal', 'missing')).map((tool) => tool.name),
    ['read_skill', 'search_memory', 'get_current_time'],
  );
});

test('执行器：未知/未授权工具、非法 JSON、缺少参数均返回失败结果而不抛错，不泄露内容', async () => {
  const { prisma, calls } = createFakePrisma({
    skills: [skill({ id: 's1', content: '秘密技能正文' })],
  });
  const tools = service(prisma);
  const execute = tools.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['get_current_time'],
  });

  const unknown = await execute({ id: 'c1', name: 'hack_tool', arguments: '{}' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.summary, '工具不可用');
  assert.ok(unknown.content.includes('hack_tool'));
  assert.ok(unknown.content.includes('当前不可用'));

  // 模型强行调用未授权工具：不可用，且不查询技能内容
  const unauthorized = await execute({ id: 'c2', name: 'read_skill', arguments: '{"slug":"alpha"}' });
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.summary, '工具不可用');
  assert.equal(unauthorized.content.includes('秘密技能正文'), false);
  assert.equal(calls.skillWhere, undefined);

  // 参数校验：使用允许全部内置工具的执行器
  const fullExecute = tools.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['read_skill', 'search_memory', 'get_current_time'],
  });
  const badJson = await fullExecute({ id: 'c3', name: 'get_current_time', arguments: '{bad' });
  assert.equal(badJson.ok, false);
  assert.equal(badJson.summary, '参数不合法');
  assert.ok(badJson.content.includes('JSON'));

  const missingSlug = await fullExecute({ id: 'c4', name: 'read_skill', arguments: '{}' });
  assert.equal(missingSlug.ok, false);
  assert.equal(missingSlug.summary, '参数不合法');
  assert.ok(missingSlug.content.includes('slug'));

  const badLimit = await fullExecute({ id: 'c5', name: 'search_memory', arguments: '{"query":"咖啡","limit":99}' });
  assert.equal(badLimit.ok, false);
  assert.equal(badLimit.summary, '参数不合法');
  assert.ok(badLimit.content.includes('limit'));
});

test('read_skill：同 slug 助手级覆盖全局；停用或不可见技能不可读；附件清单随结果返回', async () => {
  const { prisma, calls } = createFakePrisma({
    skills: [
      skill({ id: 'global', content: '全局正文', attachments: ['references/global.md'] }),
      skill({ id: 'own', agentId: MAIN, content: '助手级正文', attachments: ['references/a.md', 'scripts/b.sh'] }),
      skill({ id: 'other', agentId: 'agent-other', slug: 'secret', content: '他助手秘密' }),
      skill({ id: 'off', slug: 'disabled', content: '停用正文', enabled: false }),
    ],
  });
  const tools = service(prisma);
  const execute = tools.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['read_skill'],
  });

  const result = await execute({ id: 'c1', name: 'read_skill', arguments: '{"slug":"alpha"}' });
  assert.equal(result.ok, true);
  assert.equal(result.summary, '已读取技能：技能 Alpha');
  assert.ok(result.content.includes('[技能 · 技能 Alpha] 助手级正文'));
  assert.equal(result.content.includes('全局正文'), false);
  assert.ok(result.content.includes('附件：references/a.md、scripts/b.sh'));
  assert.deepEqual(calls.skillWhere?.OR, [{ agentId: null }, { agentId: MAIN }]);
  assert.equal(calls.skillWhere?.enabled, true);

  // 只有全局技能时读全局
  const { prisma: globalOnly, calls: globalCalls } = createFakePrisma({
    skills: [skill({ id: 'global', content: '全局正文', attachments: [] })],
  });
  const globalExecute = service(globalOnly).createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['read_skill'],
  });
  const globalResult = await globalExecute({ id: 'c2', name: 'read_skill', arguments: '{"slug":"alpha"}' });
  assert.equal(globalResult.ok, true);
  assert.ok(globalResult.content.includes('全局正文'));
  assert.ok(globalResult.content.includes('附件：（无）'));
  assert.equal(globalCalls.skillWhere?.workspaceId, 'personal');

  // 他助手技能、停用技能不可读
  const secret = await execute({ id: 'c3', name: 'read_skill', arguments: '{"slug":"secret"}' });
  assert.equal(secret.ok, false);
  assert.equal(secret.summary, '未找到技能');
  assert.equal(secret.content.includes('他助手秘密'), false);
  const disabled = await execute({ id: 'c4', name: 'read_skill', arguments: '{"slug":"disabled"}' });
  assert.equal(disabled.ok, false);
  assert.equal(disabled.content.includes('停用正文'), false);
});

test('search_memory：只查当前空间 active 的当前助手私有 + 共享条目与 active 知识页，结果带来源标注', async () => {
  const { prisma, calls } = createFakePrisma({
    entries: [
      { id: 'e1', agentId: MAIN, content: '喜欢喝咖啡', tags: ['生活'], privacyTier: 'private', updatedAt: new Date('2026-12-20T00:00:00Z') },
      { id: 'e2', agentId: null, content: '共享咖啡约定', tags: [], privacyTier: 'shared', updatedAt: new Date('2026-12-21T00:00:00Z') },
    ],
    pages: [{ id: 'p1', title: '咖啡冲煮', pageType: 'concept', tags: [], body: '手冲咖啡', updatedAt: new Date('2026-12-22T00:00:00Z') }],
  });
  const tools = service(prisma);
  const execute = tools.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['search_memory'],
  });
  const result = await execute({ id: 'c1', name: 'search_memory', arguments: '{"query":"咖啡"}' });
  assert.equal(result.ok, true);
  assert.equal(result.summary, '找到 3 条相关内容');
  assert.ok(result.content.includes('- [记忆 · 私有 · 2026-12-20] 喜欢喝咖啡'));
  assert.ok(result.content.includes('- [记忆 · 共享 · 2026-12-21] 共享咖啡约定'));
  assert.ok(result.content.includes('- [知识库 · concept · 咖啡冲煮] 手冲咖啡'));
  assert.deepEqual(calls.entryWhere, {
    workspaceId: 'personal',
    status: 'active',
    OR: [
      { agentId: MAIN, privacyTier: 'private' },
      { agentId: null, privacyTier: 'shared' },
    ],
  });
  assert.deepEqual(calls.pageWhere, { workspaceId: 'personal', status: 'active' });

  const none = await execute({ id: 'c2', name: 'search_memory', arguments: '{"query":"不存在的词"}' });
  assert.equal(none.ok, true);
  assert.equal(none.summary, '未找到相关记忆');
  assert.ok(none.content.includes('没有找到与「不存在的词」相关的记忆或知识库内容。'));

  const missing = await execute({ id: 'c3', name: 'search_memory', arguments: '{}' });
  assert.equal(missing.ok, false);
  assert.equal(missing.summary, '参数不合法');
});

test('get_current_time：返回 Asia/Shanghai 当前时间', async () => {
  const { prisma } = createFakePrisma();
  const execute = service(prisma).createExecutor({ workspaceId: 'personal', agentId: MAIN, allowedTools: ['get_current_time'] });
  const result = await execute({ id: 'c1', name: 'get_current_time', arguments: '' });
  assert.equal(result.ok, true);
  assert.match(result.content, /^当前时间（Asia\/Shanghai）：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.match(result.summary, /^当前时间 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test('执行器：结果超长截断；执行抛错转为失败结果且不泄露内部错误细节', async () => {
  const { prisma } = createFakePrisma({
    skills: [skill({ id: 'long', content: '长'.repeat(TOOL_RESULT_MAX_CHARS + 500) })],
  });
  const tools = service(prisma);
  const execute = tools.createExecutor({ workspaceId: 'personal', agentId: MAIN, allowedTools: ['read_skill'] });
  const long = await execute({ id: 'c1', name: 'read_skill', arguments: '{"slug":"alpha"}' });
  assert.equal(long.ok, true);
  assert.equal(long.content.length, TOOL_RESULT_MAX_CHARS);
  assert.ok(long.content.endsWith('…（结果已截断）'));

  const { prisma: failing } = createFakePrisma({ failSkill: true });
  const failingExecute = service(failing).createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['read_skill'],
  });
  const originalError = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args.map((item) => String(item)).join(' '));
  };
  try {
    const failed = await failingExecute({ id: 'c2', name: 'read_skill', arguments: '{"slug":"alpha"}' });
    assert.equal(failed.ok, false);
    assert.equal(failed.summary, '工具执行失败');
    assert.equal(failed.content.includes('boom secret'), false);
    assert.equal(failed.content.includes('db detail'), false);
    assert.ok(failed.content.includes('工具执行失败'));
    assert.equal(logged.some((line) => line.includes('read_skill')), true);
    assert.equal(logged.some((line) => line.includes('boom secret')), false);
  } finally {
    console.error = originalError;
  }
});

test('执行器：客户端已中止时抛 ChatAbortedError，不执行工具', async () => {
  const { prisma, calls } = createFakePrisma({ skills: [skill({ id: 's1' })] });
  const controller = new AbortController();
  controller.abort();
  const execute = service(prisma).createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['read_skill'],
    signal: controller.signal,
  });
  await assert.rejects(execute({ id: 'c1', name: 'read_skill', arguments: '{"slug":"alpha"}' }), ChatAbortedError);
  assert.equal(calls.skillWhere, undefined);
});

test('save_memory：写入当前助手私有记忆（source=tool）；默认 kind=fact；参数非法不写库；默认策略下不可用', async () => {
  const { prisma, calls } = createFakePrisma();
  const tools = service(prisma);
  const execute = tools.createExecutor({ workspaceId: 'personal', agentId: MAIN, allowedTools: ['save_memory'] });

  const saved = await execute({ id: 'c1', name: 'save_memory', arguments: '{"content":"我喜欢喝手冲咖啡"}' });
  assert.equal(saved.ok, true);
  assert.equal(saved.summary, '已保存记忆');
  assert.ok(saved.content.includes('已保存到当前助手的私有记忆（类型：fact）：我喜欢喝手冲咖啡'));
  assert.deepEqual(calls.entryCreate, {
    workspaceId: 'personal',
    agentId: MAIN,
    kind: 'fact',
    content: '我喜欢喝手冲咖啡',
    tags: [],
    privacyTier: 'private',
    source: 'tool',
    confidence: 1,
  });

  const withKind = await execute({
    id: 'c2',
    name: 'save_memory',
    arguments: '{"content":"先验证再提交","kind":"lesson"}',
  });
  assert.equal(withKind.ok, true);
  assert.equal((calls.entryCreate as Record<string, unknown>).kind, 'lesson');
  assert.ok(withKind.content.includes('类型：lesson'));

  // 参数非法：不写库
  calls.entryCreate = undefined;
  const badKind = await execute({ id: 'c3', name: 'save_memory', arguments: '{"content":"x","kind":"bad"}' });
  assert.equal(badKind.ok, false);
  assert.equal(badKind.summary, '参数不合法');
  const empty = await execute({ id: 'c4', name: 'save_memory', arguments: '{"content":"   "}' });
  assert.equal(empty.ok, false);
  assert.equal(empty.summary, '参数不合法');
  const tooLong = await execute({
    id: 'c5',
    name: 'save_memory',
    arguments: JSON.stringify({ content: '长'.repeat(1001) }),
  });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.summary, '参数不合法');
  assert.equal(calls.entryCreate, undefined);

  // 默认策略（只读允许、写入拒绝）：强行调用返回不可用且不写库
  const defaultExecute = tools.createExecutor({ workspaceId: 'personal', agentId: MAIN });
  const denied = await defaultExecute({ id: 'c6', name: 'save_memory', arguments: '{"content":"不应写入"}' });
  assert.equal(denied.ok, false);
  assert.equal(denied.summary, '工具不可用');
  assert.equal(calls.entryCreate, undefined);
});

test('append_daily_note：经 MemoryService 追加当前助手今日日记；参数非法不调用；默认策略下不可用', async () => {
  const { prisma } = createFakePrisma();
  const fakeMemory = createFakeMemory();
  const tools = service(prisma, {}, fakeMemory.memory);
  const execute = tools.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['append_daily_note'],
  });

  const appended = await execute({ id: 'c1', name: 'append_daily_note', arguments: '{"content":"下午评审通过"}' });
  assert.equal(appended.ok, true);
  assert.equal(appended.summary, '已追加今日日记');
  assert.equal(appended.content, '已追加到当前助手 2026-12-31 的每日日记。');
  assert.deepEqual(fakeMemory.calls.appendDailyNote, {
    workspaceId: 'personal',
    body: { agentId: MAIN, content: '下午评审通过' },
  });

  fakeMemory.calls.appendDailyNote = undefined;
  const empty = await execute({ id: 'c2', name: 'append_daily_note', arguments: '{"content":""}' });
  assert.equal(empty.ok, false);
  assert.equal(empty.summary, '参数不合法');
  const tooLong = await execute({
    id: 'c3',
    name: 'append_daily_note',
    arguments: JSON.stringify({ content: '长'.repeat(2001) }),
  });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.summary, '参数不合法');
  assert.equal(fakeMemory.calls.appendDailyNote, undefined);

  const defaultExecute = tools.createExecutor({ workspaceId: 'personal', agentId: MAIN });
  const denied = await defaultExecute({ id: 'c4', name: 'append_daily_note', arguments: '{"content":"x"}' });
  assert.equal(denied.ok, false);
  assert.equal(denied.summary, '工具不可用');
  assert.equal(fakeMemory.calls.appendDailyNote, undefined);
});
