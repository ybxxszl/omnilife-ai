import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatAbortedError } from '../../src/chat/upstream';
import { loadConfig } from '../../src/config';
import { MemoryService } from '../../src/memory/memory.service';
import { McpClientError, McpToolCallResult } from '../../src/mcp/mcp-client';
import { McpService } from '../../src/mcp/mcp.service';
import { PrismaService } from '../../src/prisma.service';
import { ToolDefinition } from '../../src/tools/tool-registry';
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
    pageCreate?: Record<string, unknown>;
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
      create: async (args: { data: Record<string, unknown> }) => {
        calls.pageCreate = args.data;
        return { id: 'page-1', ...args.data };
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

function createFakeMcp(options: {
  tools?: ToolDefinition[];
  callResult?: McpToolCallResult;
  callError?: Error;
} = {}) {
  const calls: {
    resolveWorkspace?: string;
    call?: { workspaceId: string; serverName: string; remoteName: string; args: Record<string, unknown> };
  } = {};
  const service = {
    resolveMcpTools: async (workspaceId: string) => {
      calls.resolveWorkspace = workspaceId;
      return options.tools ?? [];
    },
    callTool: async (
      workspaceId: string,
      serverName: string,
      remoteName: string,
      args: Record<string, unknown>,
    ): Promise<McpToolCallResult> => {
      calls.call = { workspaceId, serverName, remoteName, args };
      if (options.callError) throw options.callError;
      return options.callResult ?? { ok: true, text: '远程结果' };
    },
  };
  return { mcp: service as unknown as McpService, calls };
}

function service(
  prisma: PrismaService,
  env: Record<string, string> = {},
  memory?: MemoryService,
  mcp?: McpService,
): ToolsService {
  return new ToolsService(
    prisma,
    loadConfig({ ...BASE_ENV, ...env }),
    memory ?? createFakeMemory().memory,
    mcp ?? createFakeMcp().mcp,
  );
}

function mcpToolDefinition(name: string, serverName: string, remoteName: string): ToolDefinition {
  return {
    name,
    description: '外部搜索工具',
    kind: 'write',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    mcp: { serverName, remoteName },
  };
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
    [
      'read_skill',
      'search_memory',
      'get_current_time',
      'save_memory',
      'append_daily_note',
      'save_shared_memory',
      'save_knowledge_page',
    ],
  );
  assert.deepEqual(
    disabled.tools.map((tool) => tool.kind),
    ['read', 'read', 'read', 'write', 'write', 'write', 'write'],
  );
  assert.equal(disabled.mcpEnabled, false);
  const text = JSON.stringify(disabled);
  assert.equal(text.includes('sk-'), false);
  const enabled = service(prisma, { TOOLS_ENABLED: 'true', MCP_ENABLED: 'true' }).listTools();
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.mcpEnabled, true);
});

test('listRegisteredTools：MCP_ENABLED=false 只返回内置工具；开启后并入已启用 MCP 服务的外部工具', async () => {
  const { prisma } = createFakePrisma();
  const remote = mcpToolDefinition('mcp__docs__search', 'docs', 'search');
  const disabledMcp = createFakeMcp({ tools: [remote] });
  const disabled = service(prisma, { TOOLS_ENABLED: 'true' }, undefined, disabledMcp.mcp);
  const disabledList = await disabled.listRegisteredTools('personal');
  assert.equal(disabledList.enabled, true);
  assert.equal(disabledList.mcpEnabled, false);
  assert.deepEqual(
    disabledList.tools.map((tool) => tool.name),
    [
      'read_skill',
      'search_memory',
      'get_current_time',
      'save_memory',
      'append_daily_note',
      'save_shared_memory',
      'save_knowledge_page',
    ],
  );
  assert.equal(disabledMcp.calls.resolveWorkspace, undefined);

  const enabledMcp = createFakeMcp({ tools: [remote] });
  const enabled = service(prisma, { TOOLS_ENABLED: 'true', MCP_ENABLED: 'true' }, undefined, enabledMcp.mcp);
  const enabledList = await enabled.listRegisteredTools('personal');
  assert.equal(enabledList.mcpEnabled, true);
  assert.deepEqual(
    enabledList.tools.map((tool) => ({ name: tool.name, kind: tool.kind })),
    [
      { name: 'read_skill', kind: 'read' },
      { name: 'search_memory', kind: 'read' },
      { name: 'get_current_time', kind: 'read' },
      { name: 'save_memory', kind: 'write' },
      { name: 'append_daily_note', kind: 'write' },
      { name: 'save_shared_memory', kind: 'write' },
      { name: 'save_knowledge_page', kind: 'write' },
      { name: 'mcp__docs__search', kind: 'write' },
    ],
  );
  assert.equal(enabledMcp.calls.resolveWorkspace, 'personal');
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

test('save_shared_memory：写入共享记忆（agentId=null、privacyTier=shared、source=tool）；参数非法不写库；默认策略下不可用', async () => {
  const { prisma, calls } = createFakePrisma();
  const tools = service(prisma);
  const execute = tools.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['save_shared_memory'],
  });

  const saved = await execute({ id: 'c1', name: 'save_shared_memory', arguments: '{"content":"团队约定周五不发版"}' });
  assert.equal(saved.ok, true);
  assert.equal(saved.summary, '已保存共享记忆');
  assert.ok(saved.content.includes('已保存到共享记忆（所有助手可见，类型：fact）：团队约定周五不发版'));
  assert.deepEqual(calls.entryCreate, {
    workspaceId: 'personal',
    agentId: null,
    kind: 'fact',
    content: '团队约定周五不发版',
    tags: [],
    privacyTier: 'shared',
    source: 'tool',
    confidence: 1,
    status: 'active',
  });

  const withKind = await execute({
    id: 'c2',
    name: 'save_shared_memory',
    arguments: '{"content":"用户偏好简洁回复","kind":"preference"}',
  });
  assert.equal(withKind.ok, true);
  assert.equal((calls.entryCreate as Record<string, unknown>).kind, 'preference');
  assert.equal((calls.entryCreate as Record<string, unknown>).agentId, null);
  assert.equal((calls.entryCreate as Record<string, unknown>).privacyTier, 'shared');

  calls.entryCreate = undefined;
  const badKind = await execute({ id: 'c3', name: 'save_shared_memory', arguments: '{"content":"x","kind":"bad"}' });
  assert.equal(badKind.ok, false);
  assert.equal(badKind.summary, '参数不合法');
  const empty = await execute({ id: 'c4', name: 'save_shared_memory', arguments: '{"content":"   "}' });
  assert.equal(empty.ok, false);
  const tooLong = await execute({
    id: 'c5',
    name: 'save_shared_memory',
    arguments: JSON.stringify({ content: '长'.repeat(1001) }),
  });
  assert.equal(tooLong.ok, false);
  assert.equal(calls.entryCreate, undefined);

  const defaultExecute = tools.createExecutor({ workspaceId: 'personal', agentId: MAIN });
  const denied = await defaultExecute({ id: 'c6', name: 'save_shared_memory', arguments: '{"content":"不应写入"}' });
  assert.equal(denied.ok, false);
  assert.equal(denied.summary, '工具不可用');
  assert.equal(calls.entryCreate, undefined);
});

test('save_knowledge_page：写入知识页（status=active、sourceIds=[]、sourceKey=null）；默认 synthesis；参数非法不写库', async () => {
  const { prisma, calls } = createFakePrisma();
  const tools = service(prisma);
  const execute = tools.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['save_knowledge_page'],
  });

  const saved = await execute({
    id: 'c1',
    name: 'save_knowledge_page',
    arguments: '{"title":"咖啡冲煮笔记","body":"手冲水温 92 度。","tags":["生活","咖啡","生活"]}',
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.summary, '已保存知识页');
  assert.ok(saved.content.includes('已保存到知识库页面（类型：synthesis，标题：咖啡冲煮笔记）。'));
  assert.deepEqual(calls.pageCreate, {
    workspaceId: 'personal',
    pageType: 'synthesis',
    title: '咖啡冲煮笔记',
    tags: ['生活', '咖啡'],
    status: 'active',
    body: '手冲水温 92 度。',
    sourceIds: [],
    sourceKey: null,
  });

  const typed = await execute({
    id: 'c2',
    name: 'save_knowledge_page',
    arguments: '{"title":"实体页","body":"正文","pageType":"entity","tags":[]}',
  });
  assert.equal(typed.ok, true);
  assert.equal((calls.pageCreate as Record<string, unknown>).pageType, 'entity');
  assert.deepEqual((calls.pageCreate as Record<string, unknown>).tags, []);

  calls.pageCreate = undefined;
  const missingTitle = await execute({ id: 'c3', name: 'save_knowledge_page', arguments: '{"body":"正文"}' });
  assert.equal(missingTitle.ok, false);
  assert.equal(missingTitle.summary, '参数不合法');
  const missingBody = await execute({ id: 'c4', name: 'save_knowledge_page', arguments: '{"title":"标题"}' });
  assert.equal(missingBody.ok, false);
  const tooLongBody = await execute({
    id: 'c5',
    name: 'save_knowledge_page',
    arguments: JSON.stringify({ title: '标题', body: '长'.repeat(20001) }),
  });
  assert.equal(tooLongBody.ok, false);
  const badType = await execute({
    id: 'c6',
    name: 'save_knowledge_page',
    arguments: '{"title":"标题","body":"正文","pageType":"note"}',
  });
  assert.equal(badType.ok, false);
  const badTags = await execute({
    id: 'c7',
    name: 'save_knowledge_page',
    arguments: '{"title":"标题","body":"正文","tags":"生活"}',
  });
  assert.equal(badTags.ok, false);
  assert.equal(calls.pageCreate, undefined);

  const defaultExecute = tools.createExecutor({ workspaceId: 'personal', agentId: MAIN });
  const denied = await defaultExecute({
    id: 'c8',
    name: 'save_knowledge_page',
    arguments: '{"title":"不应写入","body":"正文"}',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.summary, '工具不可用');
  assert.equal(calls.pageCreate, undefined);
});

test('MCP 工具：MCP_ENABLED=false 不解析；开启后并入注册表并按助手策略授权（外部工具默认拒绝）', async () => {
  const remote = mcpToolDefinition('mcp__docs__search', 'docs', 'search');
  const agent: FakeAgent = { id: MAIN, workspaceId: 'personal', toolPolicy: null };
  const { prisma } = createFakePrisma({ agents: [agent] });

  const disabledMcp = createFakeMcp({ tools: [remote] });
  const disabled = service(prisma, { TOOLS_ENABLED: 'true' }, undefined, disabledMcp.mcp);
  assert.equal(disabledMcp.calls.resolveWorkspace, undefined);
  assert.deepEqual(
    (await disabled.resolveAvailableTools('personal', MAIN)).map((tool) => tool.name),
    ['read_skill', 'search_memory', 'get_current_time'],
  );
  const disabledPolicy = await disabled.getToolPolicy('personal', MAIN);
  assert.deepEqual(disabledPolicy.tools, ['read_skill', 'search_memory', 'get_current_time']);

  const enabledMcp = createFakeMcp({ tools: [remote] });
  const enabled = service(prisma, { TOOLS_ENABLED: 'true', MCP_ENABLED: 'true' }, undefined, enabledMcp.mcp);
  // 默认策略：外部工具 kind=write → 不出现
  assert.deepEqual(
    (await enabled.resolveAvailableTools('personal', MAIN)).map((tool) => tool.name),
    ['read_skill', 'search_memory', 'get_current_time'],
  );
  assert.equal(enabledMcp.calls.resolveWorkspace, 'personal');
  // 显式 allow 后可用
  agent.toolPolicy = { allow: ['mcp__docs__search'], deny: [] };
  const available = await enabled.resolveAvailableTools('personal', MAIN);
  assert.deepEqual(available.map((tool) => tool.name), ['mcp__docs__search']);
  assert.deepEqual(available[0].mcp, { serverName: 'docs', remoteName: 'search' });
  const policy = await enabled.getToolPolicy('personal', MAIN);
  assert.deepEqual(policy.tools, ['mcp__docs__search']);
});

test('执行器：外部 MCP 工具分派到 McpService；未绑定不可用；远程错误/协议错误/不可用均降级且不泄露细节', async () => {
  const remote = mcpToolDefinition('mcp__docs__search', 'docs', 'search');
  const { prisma } = createFakePrisma();
  const fakeMcp = createFakeMcp({ callResult: { ok: true, text: '远程结果：命中 2 条' } });
  const tools = service(prisma, {}, undefined, fakeMcp.mcp);
  const execute = tools.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['mcp__docs__search'],
    mcpTools: [{ name: remote.name, serverName: 'docs', remoteName: 'search' }],
  });

  const ok = await execute({ id: 'c1', name: 'mcp__docs__search', arguments: '{"query":"咖啡"}' });
  assert.equal(ok.ok, true);
  assert.equal(ok.summary, '已完成外部工具调用');
  assert.equal(ok.content, '远程结果：命中 2 条');
  assert.deepEqual(fakeMcp.calls.call, {
    workspaceId: 'personal',
    serverName: 'docs',
    remoteName: 'search',
    args: { query: '咖啡' },
  });

  // 远程 isError：结果文本保留、摘要为外部工具返回错误
  const remoteError = service(prisma, {}, undefined, createFakeMcp({ callResult: { ok: false, text: '参数缺失' } }).mcp);
  const remoteErrorExecute = remoteError.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['mcp__docs__search'],
    mcpTools: [{ name: remote.name, serverName: 'docs', remoteName: 'search' }],
  });
  const isError = await remoteErrorExecute({ id: 'c2', name: 'mcp__docs__search', arguments: '{}' });
  assert.equal(isError.ok, false);
  assert.equal(isError.summary, '外部工具返回错误');
  assert.equal(isError.content, '参数缺失');

  // 协议/网络错误：统一外部工具调用失败，不回显令牌或 URL
  const failing = service(
    prisma,
    {},
    undefined,
    createFakeMcp({ callError: new McpClientError('network') }).mcp,
  );
  const failingExecute = failing.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['mcp__docs__search'],
    mcpTools: [{ name: remote.name, serverName: 'docs', remoteName: 'search' }],
  });
  const originalError = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args.map((item) => String(item)).join(' '));
  };
  try {
    const failed = await failingExecute({ id: 'c3', name: 'mcp__docs__search', arguments: '{"query":"x"}' });
    assert.equal(failed.ok, false);
    assert.equal(failed.summary, '外部工具调用失败');
    assert.equal(failed.content, '外部工具调用失败，请稍后重试或直接回答。');
    assert.ok(logged.some((line) => line.includes('MCP 工具调用失败 docs')));
    assert.equal(logged.some((line) => line.includes('secret-token')), false);
  } finally {
    console.error = originalError;
  }

  // 服务已被删除/禁用：工具不可用
  const unavailable = service(prisma, {}, undefined, createFakeMcp({ callError: new McpClientError('unavailable') }).mcp);
  const unavailableExecute = unavailable.createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['mcp__docs__search'],
    mcpTools: [{ name: remote.name, serverName: 'docs', remoteName: 'search' }],
  });
  const gone = await unavailableExecute({ id: 'c4', name: 'mcp__docs__search', arguments: '{}' });
  assert.equal(gone.ok, false);
  assert.equal(gone.summary, '工具不可用');

  // 未提供绑定：即使名字在 allowed 中也不可用
  const unbound = tools.createExecutor({ workspaceId: 'personal', agentId: MAIN, allowedTools: ['mcp__docs__search'] });
  const missing = await unbound({ id: 'c5', name: 'mcp__docs__search', arguments: '{}' });
  assert.equal(missing.ok, false);
  assert.equal(missing.summary, '工具不可用');
  assert.equal(fakeMcp.calls.call?.remoteName, 'search');

  // 中止信号：抛 ChatAbortedError 且不调用远程
  const aborted = new AbortController();
  aborted.abort();
  const abortedMcp = createFakeMcp();
  const abortedExecute = service(prisma, {}, undefined, abortedMcp.mcp).createExecutor({
    workspaceId: 'personal',
    agentId: MAIN,
    allowedTools: ['mcp__docs__search'],
    mcpTools: [{ name: remote.name, serverName: 'docs', remoteName: 'search' }],
    signal: aborted.signal,
  });
  await assert.rejects(abortedExecute({ id: 'c6', name: 'mcp__docs__search', arguments: '{}' }), ChatAbortedError);
  assert.equal(abortedMcp.calls.call, undefined);
});
