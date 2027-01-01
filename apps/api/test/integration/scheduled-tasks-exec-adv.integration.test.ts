import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { JobsSchedulerService } from '../../src/jobs/jobs-scheduler.service';
import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp, TestContext } from './helpers';

const SCHED_API_KEY = 'sk-sched-adv-secret-12345678';
const FALLBACK_API_KEY = 'sk-sched-fallback-secret-12345678';
const MODEL_NAME = 'sched-adv-model';
const FALLBACK_MODEL_NAME = 'sched-adv-fallback-model';

interface FakeToolCall {
  id: string;
  name: string;
  arguments: string;
}

interface FakeStep {
  content?: string[];
  toolCalls?: FakeToolCall[];
}

interface RecordedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown> | null;
}

interface FakeUpstream {
  baseUrl: string;
  state: {
    completeText: string;
    fail: boolean;
    steps: FakeStep[];
    requests: RecordedRequest[];
  };
  close(): Promise<void>;
}

async function startFakeUpstream(): Promise<FakeUpstream> {
  const state = {
    completeText: '定时任务回复：收到。',
    fail: false,
    steps: [] as FakeStep[],
    requests: [] as RecordedRequest[],
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body: Record<string, unknown> | null = null;
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      } catch {
        body = null;
      }
      state.requests.push({ url: req.url ?? '', headers: req.headers, body });
      if (state.fail) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(`{"error":"upstream leaked body ${SCHED_API_KEY}"}`);
        return;
      }
      if (body?.stream === true) {
        const step = state.steps.shift() ?? { content: [state.completeText] };
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        for (const text of step.content ?? []) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
        }
        const calls = step.toolCalls ?? [];
        calls.forEach((call, index) => {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index, id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
        });
        if (calls.length > 0) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: state.completeText } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    state,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const EMPTY_MODEL_ENV: Record<string, string> = {
  MODEL_BASE_URL: '',
  MODEL_API_KEY: '',
  MODEL_NAME: '',
  MODEL_FALLBACK_BASE_URL: '',
  MODEL_FALLBACK_API_KEY: '',
  MODEL_FALLBACK_NAME: '',
};

function modelEnv(upstream: FakeUpstream, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    MODEL_BASE_URL: upstream.baseUrl,
    MODEL_API_KEY: SCHED_API_KEY,
    MODEL_NAME,
    MODEL_FALLBACK_BASE_URL: '',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: '',
    ...overrides,
  };
}

interface TaskView {
  id: string;
  name: string;
  prompt: string;
  schedule: string;
  timezone: string;
  delivery: 'none' | 'inbox';
  enabled: boolean;
  model: string | null;
  maxRetries: number;
  retryCount: number;
  retryAt: string | null;
  agentId: string;
  agent: { id: string; slug: string; name: string; emoji: string };
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRun: TaskRunView | null;
}

interface TaskRunView {
  id: string;
  taskId: string;
  status: 'running' | 'success' | 'failed' | 'skipped';
  trigger: 'event' | 'schedule' | 'manual';
  startedAt: string;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  conversationId: string | null;
  inboxItemId: string | null;
  details: unknown;
}

async function createTask(
  ctx: TestContext,
  cookie: string,
  body: Record<string, unknown>,
): Promise<TaskView> {
  const res = await request(ctx, 'POST', '/scheduled-tasks', { cookie, body });
  const text = await res.text();
  assert.equal(res.status, 201, `创建任务应成功：${text}`);
  return (JSON.parse(text) as { task: TaskView }).task;
}

function toolNames(request: RecordedRequest | undefined): string[] {
  const tools = request?.body?.tools;
  if (!Array.isArray(tools)) return [];
  return tools.map((tool) => ((tool as { function?: { name?: string } }).function?.name ?? '') as string);
}

function requestMessages(request: RecordedRequest | undefined): Array<Record<string, unknown>> {
  return (request?.body?.messages as Array<Record<string, unknown>> | undefined) ?? [];
}

test('场景 1 + 2（无人值守只读工具调用；写入与 MCP 外部工具不提供、不创建确认）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({ ...modelEnv(upstream), TOOLS_ENABLED: 'true', MCP_ENABLED: 'false' });
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    await ctx.prisma.skill.create({
      data: {
        workspaceId: 'personal',
        agentId: main.id,
        slug: 'brief-guide',
        name: '简报指南',
        description: '写简报的步骤',
        content: '技能正文标记 SKILL_BODY_MARKER',
      },
    });
    // 策略显式允许写入工具与外部 MCP 工具名，验证定时任务仍只提供内置只读工具
    await ctx.prisma.agent.update({
      where: { id: main.id },
      data: {
        toolPolicy: {
          allow: [
            'read_skill',
            'search_memory',
            'get_current_time',
            'save_memory',
            'append_daily_note',
            'save_shared_memory',
            'save_knowledge_page',
            'mcp__demo__echo',
          ],
          deny: [],
        },
      },
    });

    const task = await createTask(ctx, cookie, {
      name: '工具任务',
      prompt: '看看现在几点',
      schedule: '0 8 * * *',
      delivery: 'inbox',
      agentId: main.id,
    });

    upstream.state.steps = [
      { toolCalls: [{ id: 'call_1', name: 'get_current_time', arguments: '{}' }] },
      { content: ['现在是 ', '下午好。'] },
    ];
    const runRes = await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie });
    assert.equal(runRes.status, 200);
    const runBody = (await runRes.json()) as { run: TaskRunView };
    assert.equal(runBody.run.status, 'success');
    assert.equal(runBody.run.summary, '已生成回复（8 字），已投递到收件箱');
    const details = runBody.run.details as {
      model: string | null;
      replyChars: number;
      toolCalls: Array<{ name: string; ok: boolean; summary: string }>;
    };
    assert.equal(details.model, null);
    assert.equal(details.replyChars, 8);
    assert.equal(details.toolCalls.length, 1);
    assert.equal(details.toolCalls[0].name, 'get_current_time');
    assert.equal(details.toolCalls[0].ok, true);
    assert.match(details.toolCalls[0].summary, /^当前时间 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    // 上游两次请求：流式工具循环；只提供内置只读工具；技能上下文为目录模式
    assert.equal(upstream.state.requests.length, 2);
    const firstRequest = upstream.state.requests[0];
    assert.equal(firstRequest.body?.stream, true);
    assert.equal(firstRequest.body?.model, MODEL_NAME);
    assert.equal(firstRequest.headers.authorization, `Bearer ${SCHED_API_KEY}`);
    assert.deepEqual(toolNames(firstRequest), ['read_skill', 'search_memory', 'get_current_time']);
    const firstMessages = requestMessages(firstRequest);
    assert.equal(firstMessages.length, 2);
    const systemPrompt = String(firstMessages[0].content ?? '');
    assert.match(systemPrompt, /# 工具/);
    assert.match(systemPrompt, /brief-guide · 简报指南：写简报的步骤/);
    assert.equal(systemPrompt.includes('SKILL_BODY_MARKER'), false);
    const secondMessages = requestMessages(upstream.state.requests[1]);
    assert.equal(secondMessages.length, 4);
    assert.equal(secondMessages[2].role, 'assistant');
    assert.ok(Array.isArray(secondMessages[2].tool_calls));
    assert.equal(secondMessages[3].role, 'tool');
    assert.match(String(secondMessages[3].content ?? ''), /当前时间（Asia\/Shanghai）/);

    const conversation = await ctx.prisma.conversation.findUniqueOrThrow({
      where: { id: runBody.run.conversationId! },
      include: { messages: { orderBy: [{ createdAt: 'asc' }] } },
    });
    assert.equal(conversation.isolated, true);
    assert.deepEqual(
      conversation.messages.map((message) => ({ role: message.role, content: message.content })),
      [
        { role: 'user', content: '看看现在几点' },
        { role: 'assistant', content: '现在是 下午好。' },
      ],
    );
    const inboxItem = await ctx.prisma.inboxItem.findUniqueOrThrow({ where: { id: runBody.run.inboxItemId! } });
    assert.equal(inboxItem.content, '现在是 下午好。');

    // 无人值守不创建确认记录，也不产生任何写入
    assert.equal(await ctx.prisma.toolConfirmation.count(), 0);
    assert.equal(await ctx.prisma.memoryEntry.count(), 0);
    assert.equal(await ctx.prisma.knowledgePage.count(), 0);

    // 模型尝试调用未提供的写入工具：执行器拒绝，不写入，记失败工具结果
    upstream.state.steps = [
      { toolCalls: [{ id: 'call_w', name: 'save_memory', arguments: JSON.stringify({ content: '偷偷写入' }) }] },
      { content: ['没有写入'] },
    ];
    const writeRunRes = await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie });
    const writeRun = ((await writeRunRes.json()) as { run: TaskRunView }).run;
    assert.equal(writeRun.status, 'success');
    const writeDetails = writeRun.details as {
      toolCalls: Array<{ name: string; ok: boolean; summary: string }>;
    };
    assert.deepEqual(writeDetails.toolCalls, [{ name: 'save_memory', ok: false, summary: '工具不可用' }]);
    assert.equal(await ctx.prisma.memoryEntry.count(), 0);
    assert.equal(await ctx.prisma.toolConfirmation.count(), 0);
    const writeToolMessage = requestMessages(upstream.state.requests.at(-1)).at(-1);
    assert.equal(writeToolMessage?.role, 'tool');
    assert.match(String(writeToolMessage?.content ?? ''), /当前不可用/);
    const latestInbox = await ctx.prisma.inboxItem.findFirstOrThrow({
      where: { taskId: task.id },
      orderBy: [{ createdAt: 'desc' }],
    });
    assert.equal(latestInbox.content, '没有写入');

    // 助手策略不允许任何工具：不发送 tools、不走工具循环，退回非流式补全
    await ctx.prisma.agent.update({ where: { id: main.id }, data: { toolPolicy: { allow: [], deny: [] } } });
    upstream.state.steps = [];
    upstream.state.completeText = '纯文本回复';
    const plainRunRes = await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie });
    const plainRun = ((await plainRunRes.json()) as { run: TaskRunView }).run;
    assert.equal(plainRun.status, 'success');
    const plainDetails = plainRun.details as { toolCalls: unknown[]; model: string | null };
    assert.deepEqual(plainDetails.toolCalls, []);
    assert.equal(plainDetails.model, null);
    const plainRequest = upstream.state.requests.at(-1);
    assert.equal(plainRequest?.body?.stream, false);
    assert.equal(plainRequest?.body?.tools, undefined);
    assert.equal(String(requestMessages(plainRequest)[0]?.content ?? '').includes('# 工具'), false);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 3（任务级模型覆盖：仅主端点覆盖模型名，备用端点仍用环境变量模型）', async () => {
  await resetDatabase();
  const primary = await startFakeUpstream();
  const fallback = await startFakeUpstream();
  const ctx = await startTestApp({
    ...modelEnv(primary, {
      MODEL_FALLBACK_BASE_URL: fallback.baseUrl,
      MODEL_FALLBACK_API_KEY: FALLBACK_API_KEY,
      MODEL_FALLBACK_NAME: FALLBACK_MODEL_NAME,
    }),
    TOOLS_ENABLED: 'false',
  });
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    // 创建时去空白保存，默认未覆盖时回退环境变量模型名
    const overridden = await createTask(ctx, cookie, {
      name: '覆盖模型任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      model: '  custom-model-x  ',
    });
    assert.equal(overridden.model, 'custom-model-x');
    assert.equal(overridden.maxRetries, 0);
    assert.equal(overridden.retryCount, 0);
    assert.equal(overridden.retryAt, null);
    await request(ctx, 'POST', `/scheduled-tasks/${overridden.id}/run`, { cookie });
    assert.equal(primary.state.requests.at(-1)?.body?.model, 'custom-model-x');
    assert.equal(fallback.state.requests.length, 0);

    const plain = await createTask(ctx, cookie, {
      name: '默认模型任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
    });
    assert.equal(plain.model, null);
    await request(ctx, 'POST', `/scheduled-tasks/${plain.id}/run`, { cookie });
    assert.equal(primary.state.requests.at(-1)?.body?.model, MODEL_NAME);

    // 主端点失败回退备用：主端点用覆盖模型名，备用端点用环境变量备用模型名
    primary.state.fail = true;
    const fallbackTask = await createTask(ctx, cookie, {
      name: '回退任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      model: 'custom-model-y',
    });
    const fallbackRun = (await (
      await request(ctx, 'POST', `/scheduled-tasks/${fallbackTask.id}/run`, { cookie })
    ).json()) as { run: TaskRunView };
    assert.equal(fallbackRun.run.status, 'success');
    assert.equal(primary.state.requests.at(-1)?.body?.model, 'custom-model-y');
    assert.equal(fallback.state.requests.at(-1)?.body?.model, FALLBACK_MODEL_NAME);
    assert.equal(fallback.state.requests.at(-1)?.headers.authorization, `Bearer ${FALLBACK_API_KEY}`);
    primary.state.fail = false;

    // 更新：去空白覆盖、null 与空白清除
    const patched = await request(ctx, 'PATCH', `/scheduled-tasks/${overridden.id}`, {
      cookie,
      body: { model: '  another-model  ' },
    });
    assert.equal(((await patched.json()) as { task: TaskView }).task.model, 'another-model');
    const cleared = await request(ctx, 'PATCH', `/scheduled-tasks/${overridden.id}`, {
      cookie,
      body: { model: null },
    });
    assert.equal(((await cleared.json()) as { task: TaskView }).task.model, null);
    const blanked = await request(ctx, 'PATCH', `/scheduled-tasks/${overridden.id}`, {
      cookie,
      body: { model: '   ' },
    });
    assert.equal(((await blanked.json()) as { task: TaskView }).task.model, null);
  } finally {
    await ctx.close();
    await primary.close();
    await fallback.close();
  }
});

test('场景 4（失败自动重试 5/10/15 分钟、次数用尽与成功重置）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({ ...modelEnv(upstream), TOOLS_ENABLED: 'false' });
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const scheduler = ctx.app.get(JobsSchedulerService);
    const past = new Date(Date.now() - 60_000);

    upstream.state.fail = true;
    const task = await createTask(ctx, cookie, {
      name: '重试任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      delivery: 'inbox',
      maxRetries: 2,
    });
    assert.equal(task.maxRetries, 2);
    await ctx.prisma.scheduledTask.update({ where: { id: task.id }, data: { nextRunAt: past } });

    // 第一次定时失败：安排 5 分钟后重试
    const t1 = new Date();
    await scheduler.tick(t1);
    const runs1 = await ctx.prisma.scheduledTaskRun.findMany({
      where: { taskId: task.id },
      orderBy: [{ startedAt: 'asc' }],
    });
    assert.equal(runs1.length, 1);
    assert.equal(runs1[0].status, 'failed');
    assert.equal(runs1[0].trigger, 'schedule');
    assert.equal(runs1[0].error, '模型服务返回错误（HTTP 500）');
    const details1 = runs1[0].details as { attempt: number; retryAt: string | null };
    assert.equal(details1.attempt, 1);
    assert.ok(details1.retryAt);
    const row1 = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(row1.retryCount, 1);
    assert.ok(row1.retryAt);
    assert.equal(row1.retryAt.getTime() - runs1[0].finishedAt!.getTime(), 5 * 60_000);
    assert.equal(row1.retryAt.toISOString(), details1.retryAt);
    assert.ok(row1.nextRunAt && row1.nextRunAt.getTime() > t1.getTime());

    // 未到 retryAt 的 tick 不重复执行
    await scheduler.tick(new Date());
    assert.equal(await ctx.prisma.scheduledTaskRun.count({ where: { taskId: task.id } }), 1);

    // 第二次重试到期：10 分钟后再次重试
    await ctx.prisma.scheduledTask.update({ where: { id: task.id }, data: { retryAt: past } });
    await scheduler.tick(new Date());
    const runs2 = await ctx.prisma.scheduledTaskRun.findMany({
      where: { taskId: task.id },
      orderBy: [{ startedAt: 'asc' }],
    });
    assert.equal(runs2.length, 2);
    assert.equal(runs2[1].status, 'failed');
    const details2 = runs2[1].details as { attempt: number; retryAt: string | null };
    assert.equal(details2.attempt, 2);
    const row2 = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(row2.retryCount, 2);
    assert.ok(row2.retryAt);
    assert.equal(row2.retryAt.getTime() - runs2[1].finishedAt!.getTime(), 10 * 60_000);

    // 第三次（最后一次）重试：次数用尽，不再安排重试
    await ctx.prisma.scheduledTask.update({ where: { id: task.id }, data: { retryAt: past } });
    await scheduler.tick(new Date());
    const runs3 = await ctx.prisma.scheduledTaskRun.findMany({
      where: { taskId: task.id },
      orderBy: [{ startedAt: 'asc' }],
    });
    assert.equal(runs3.length, 3);
    const details3 = runs3[2].details as { attempt: number; retryAt: string | null };
    assert.equal(details3.attempt, 3);
    assert.equal(details3.retryAt, null);
    const row3 = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(row3.retryCount, 0);
    assert.equal(row3.retryAt, null);
    assert.equal(await ctx.prisma.inboxItem.count({ where: { taskId: task.id } }), 0);

    // 成功重置：失败一次后恢复上游，重试到期成功并清空重试状态
    const recover = await createTask(ctx, cookie, {
      name: '恢复任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      delivery: 'inbox',
      maxRetries: 1,
    });
    await ctx.prisma.scheduledTask.update({ where: { id: recover.id }, data: { nextRunAt: past } });
    await scheduler.tick(new Date());
    const failedRow = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: recover.id } });
    assert.equal(failedRow.retryCount, 1);
    assert.ok(failedRow.retryAt);

    upstream.state.fail = false;
    await ctx.prisma.scheduledTask.update({ where: { id: recover.id }, data: { retryAt: past } });
    await scheduler.tick(new Date());
    const recoveredRuns = await ctx.prisma.scheduledTaskRun.findMany({
      where: { taskId: recover.id },
      orderBy: [{ startedAt: 'asc' }],
    });
    assert.equal(recoveredRuns.length, 2);
    assert.equal(recoveredRuns[1].status, 'success');
    assert.equal(recoveredRuns[1].trigger, 'schedule');
    const recoveredDetails = recoveredRuns[1].details as {
      model: string | null;
      toolCalls: unknown[];
      delivery: string;
    };
    assert.equal(recoveredDetails.model, null);
    assert.deepEqual(recoveredDetails.toolCalls, []);
    assert.equal(recoveredDetails.delivery, 'inbox');
    const recoveredRow = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: recover.id } });
    assert.equal(recoveredRow.retryCount, 0);
    assert.equal(recoveredRow.retryAt, null);
    assert.equal(await ctx.prisma.inboxItem.count({ where: { taskId: recover.id } }), 1);

    // 失败记录不泄露密钥与上游地址
    const allRuns = await ctx.prisma.scheduledTaskRun.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(JSON.stringify(allRuns).includes(SCHED_API_KEY), false);
    assert.equal(JSON.stringify(allRuns).includes(upstream.baseUrl), false);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 5（跳过、手动触发与配置变更的重试边界）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({ ...modelEnv(upstream), TOOLS_ENABLED: 'false' });
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const scheduler = ctx.app.get(JobsSchedulerService);
    const future = new Date(Date.now() + 30 * 60_000);
    const past = new Date(Date.now() - 60_000);

    // 手动触发失败不安排重试
    upstream.state.fail = true;
    const task = await createTask(ctx, cookie, {
      name: '手动任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      maxRetries: 2,
    });
    const manualFail = (await (
      await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie })
    ).json()) as { run: TaskRunView; task: TaskView };
    assert.equal(manualFail.run.status, 'failed');
    assert.deepEqual(manualFail.run.details, { attempt: 1, retryAt: null });
    assert.equal(manualFail.task.retryCount, 0);
    assert.equal(manualFail.task.retryAt, null);

    // 手动触发成功重置重试状态
    await ctx.prisma.scheduledTask.update({
      where: { id: task.id },
      data: { retryCount: 2, retryAt: future },
    });
    upstream.state.fail = false;
    const manualOk = (await (
      await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie })
    ).json()) as { run: TaskRunView; task: TaskView };
    assert.equal(manualOk.run.status, 'success');
    assert.equal(manualOk.task.retryCount, 0);
    assert.equal(manualOk.task.retryAt, null);

    // 配置变更：改 schedule / timezone / enabled 重置重试状态；改名称/模型/重试次数不重置
    const restoreRetry = async (): Promise<void> => {
      await ctx.prisma.scheduledTask.update({
        where: { id: task.id },
        data: { retryCount: 1, retryAt: future, enabled: true, nextRunAt: future },
      });
    };
    await restoreRetry();
    const renamed = await request(ctx, 'PATCH', `/scheduled-tasks/${task.id}`, {
      cookie,
      body: { name: '手动任务（改名）', model: 'custom-model-z', maxRetries: 3 },
    });
    const renamedTask = ((await renamed.json()) as { task: TaskView }).task;
    assert.equal(renamedTask.retryCount, 1);
    assert.ok(renamedTask.retryAt);

    const schedulePatched = await request(ctx, 'PATCH', `/scheduled-tasks/${task.id}`, {
      cookie,
      body: { schedule: '*/30 * * * *' },
    });
    const scheduleTask = ((await schedulePatched.json()) as { task: TaskView }).task;
    assert.equal(scheduleTask.retryCount, 0);
    assert.equal(scheduleTask.retryAt, null);

    await restoreRetry();
    const timezonePatched = await request(ctx, 'PATCH', `/scheduled-tasks/${task.id}`, {
      cookie,
      body: { timezone: 'UTC' },
    });
    const timezoneTask = ((await timezonePatched.json()) as { task: TaskView }).task;
    assert.equal(timezoneTask.retryCount, 0);
    assert.equal(timezoneTask.retryAt, null);

    await restoreRetry();
    const disabled = await request(ctx, 'PATCH', `/scheduled-tasks/${task.id}`, {
      cookie,
      body: { enabled: false },
    });
    const disabledTask = ((await disabled.json()) as { task: TaskView }).task;
    assert.equal(disabledTask.retryCount, 0);
    assert.equal(disabledTask.retryAt, null);
    assert.equal(disabledTask.nextRunAt, null);

    // 租约冲突：跳过且保留重试状态与租约，下个 tick 仍可执行
    const lockedUntil = new Date(Date.now() + 5 * 60_000);
    await ctx.prisma.scheduledTask.update({
      where: { id: task.id },
      data: {
        enabled: true,
        schedule: '0 8 * * *',
        nextRunAt: future,
        retryCount: 1,
        retryAt: past,
        lockedUntil,
      },
    });
    const beforeRuns = await ctx.prisma.scheduledTaskRun.count({ where: { taskId: task.id } });
    await scheduler.tick(new Date());
    const lockedRuns = await ctx.prisma.scheduledTaskRun.findMany({
      where: { taskId: task.id, status: 'skipped' },
      orderBy: [{ startedAt: 'desc' }],
    });
    assert.equal(await ctx.prisma.scheduledTaskRun.count({ where: { taskId: task.id } }), beforeRuns + 1);
    assert.equal(lockedRuns[0].summary, '任务正在执行，跳过');
    const lockedRow = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(lockedRow.retryCount, 1);
    assert.equal(lockedRow.retryAt?.toISOString(), past.toISOString());
    assert.equal(lockedRow.lockedUntil?.toISOString(), lockedUntil.toISOString());

    await ctx.prisma.scheduledTask.update({ where: { id: task.id }, data: { lockedUntil: null } });
    await scheduler.tick(new Date());
    const unlockedRow = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(unlockedRow.retryCount, 0);
    assert.equal(unlockedRow.retryAt, null);
    assert.equal(
      await ctx.prisma.scheduledTaskRun.count({ where: { taskId: task.id, status: 'success' } }),
      2,
    );
  } finally {
    await ctx.close();
    await upstream.close();
  }

  // 未配置模型跳过：清除重试状态（手动与定时均清除）
  await resetDatabase();
  const noModel = await startTestApp({ ...EMPTY_MODEL_ENV });
  try {
    const login = await loginAsAdmin(noModel);
    const cookie = cookiePair(login.setCookie);
    const scheduler = noModel.app.get(JobsSchedulerService);
    const future = new Date(Date.now() + 30 * 60_000);
    const past = new Date(Date.now() - 60_000);
    const task = await createTask(noModel, cookie, {
      name: '无模型任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      maxRetries: 2,
    });
    await noModel.prisma.scheduledTask.update({
      where: { id: task.id },
      data: { retryCount: 1, retryAt: future },
    });
    const manual = (await (
      await request(noModel, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie })
    ).json()) as { run: TaskRunView; task: TaskView };
    assert.equal(manual.run.status, 'skipped');
    assert.equal(manual.run.summary, '未配置模型，已跳过');
    assert.equal(manual.task.retryCount, 0);
    assert.equal(manual.task.retryAt, null);

    await noModel.prisma.scheduledTask.update({
      where: { id: task.id },
      data: { retryCount: 1, retryAt: past, nextRunAt: future },
    });
    await scheduler.tick(new Date());
    const skippedRun = await noModel.prisma.scheduledTaskRun.findFirstOrThrow({
      where: { taskId: task.id, trigger: 'schedule', status: 'skipped' },
    });
    assert.equal(skippedRun.summary, '未配置模型，已跳过');
    const row = await noModel.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(row.retryCount, 0);
    assert.equal(row.retryAt, null);
  } finally {
    await noModel.close();
  }
});

test('场景 6（输入校验：模型覆盖与失败自动重试的创建、更新与列表字段）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({ ...modelEnv(upstream), TOOLS_ENABLED: 'false' });
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    const base = { name: '校验任务', prompt: '总结一下', schedule: '0 8 * * *' };
    const invalidBodies: unknown[] = [
      { ...base, model: 123 },
      { ...base, model: 'a'.repeat(129) },
      { ...base, model: 'bad\nmodel' },
      { ...base, model: 'bad\u0000model' },
      { ...base, maxRetries: -1 },
      { ...base, maxRetries: 4 },
      { ...base, maxRetries: 1.5 },
      { ...base, maxRetries: '1' },
      { ...base, maxRetries: null },
      { ...base, maxRetries: true },
    ];
    for (const body of invalidBodies) {
      const res = await request(ctx, 'POST', '/scheduled-tasks', { cookie, body });
      assert.equal(res.status, 400, `应 400：${JSON.stringify(body).slice(0, 120)}`);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }
    assert.equal(await ctx.prisma.scheduledTask.count(), 0);

    const created = await createTask(ctx, cookie, {
      ...base,
      model: '  gpt-4o-mini  ',
      maxRetries: 3,
    });
    assert.equal(created.model, 'gpt-4o-mini');
    assert.equal(created.maxRetries, 3);
    assert.equal(created.retryCount, 0);
    assert.equal(created.retryAt, null);

    for (const body of [{ model: 5 }, { model: 'a'.repeat(129) }, { maxRetries: 5 }, { maxRetries: '2' }, { maxRetries: null }]) {
      const res = await request(ctx, 'PATCH', `/scheduled-tasks/${created.id}`, { cookie, body });
      assert.equal(res.status, 400, `应 400：${JSON.stringify(body)}`);
    }
    const patched = await request(ctx, 'PATCH', `/scheduled-tasks/${created.id}`, {
      cookie,
      body: { maxRetries: 1 },
    });
    assert.equal(((await patched.json()) as { task: TaskView }).task.maxRetries, 1);
    const cleared = await request(ctx, 'PATCH', `/scheduled-tasks/${created.id}`, {
      cookie,
      body: { model: null },
    });
    assert.equal(((await cleared.json()) as { task: TaskView }).task.model, null);

    const list = (await (await request(ctx, 'GET', '/scheduled-tasks', { cookie })).json()) as { tasks: TaskView[] };
    assert.equal(list.tasks.length, 1);
    assert.equal(list.tasks[0].model, null);
    assert.equal(list.tasks[0].maxRetries, 1);
    assert.equal(list.tasks[0].retryCount, 0);
    assert.equal(list.tasks[0].retryAt, null);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 7（反向 / 边界与隔离：关闭工具、0 次重试、任务间重试隔离与脱敏）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp({ ...modelEnv(upstream), TOOLS_ENABLED: 'false', MCP_ENABLED: 'false' });
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const scheduler = ctx.app.get(JobsSchedulerService);
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    const coder = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'coder' } });
    const past = new Date(Date.now() - 60_000);

    // TOOLS_ENABLED=false：不走工具循环、不发送 tools，模型覆盖仍生效
    const plainTask = await createTask(ctx, cookie, {
      name: '纯文本任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      model: 'custom-model-z',
    });
    const plainRun = (await (
      await request(ctx, 'POST', `/scheduled-tasks/${plainTask.id}/run`, { cookie })
    ).json()) as { run: TaskRunView };
    assert.equal(plainRun.run.status, 'success');
    const plainDetails = plainRun.run.details as { toolCalls: unknown[]; model: string | null };
    assert.deepEqual(plainDetails.toolCalls, []);
    assert.equal(plainDetails.model, 'custom-model-z');
    const plainRequest = upstream.state.requests.at(-1);
    assert.equal(plainRequest?.body?.stream, false);
    assert.equal(plainRequest?.body?.tools, undefined);
    assert.equal(plainRequest?.body?.model, 'custom-model-z');

    // maxRetries=0：定时失败不安排重试
    upstream.state.fail = true;
    const noRetryTask = await createTask(ctx, cookie, {
      name: '不重试任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      maxRetries: 0,
    });
    await ctx.prisma.scheduledTask.update({ where: { id: noRetryTask.id }, data: { nextRunAt: past } });
    await scheduler.tick(new Date());
    const noRetryRun = await ctx.prisma.scheduledTaskRun.findFirstOrThrow({
      where: { taskId: noRetryTask.id, status: 'failed' },
    });
    assert.deepEqual(noRetryRun.details, { attempt: 1, retryAt: null });
    const noRetryRow = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: noRetryTask.id } });
    assert.equal(noRetryRow.retryCount, 0);
    assert.equal(noRetryRow.retryAt, null);
    upstream.state.fail = false;

    // 同一 tick 内：一条任务因助手停用失败并安排重试，另一条任务照常成功且重试状态独立
    const failing = await createTask(ctx, cookie, {
      name: '失败重试任务',
      prompt: '检查待办',
      schedule: '0 8 * * *',
      maxRetries: 1,
      agentId: coder.id,
    });
    const healthy = await createTask(ctx, cookie, {
      name: '正常任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      maxRetries: 1,
      agentId: main.id,
    });
    await ctx.prisma.agent.update({ where: { id: coder.id }, data: { enabled: false } });
    await ctx.prisma.scheduledTask.updateMany({
      where: { id: { in: [failing.id, healthy.id] } },
      data: { nextRunAt: past, lockedUntil: null, retryCount: 0, retryAt: null },
    });
    await scheduler.tick(new Date());
    const failingRow = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: failing.id } });
    assert.equal(failingRow.retryCount, 1);
    assert.ok(failingRow.retryAt && failingRow.retryAt.getTime() > Date.now());
    const healthyRow = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: healthy.id } });
    assert.equal(healthyRow.retryCount, 0);
    assert.equal(healthyRow.retryAt, null);
    const failingRun = await ctx.prisma.scheduledTaskRun.findFirstOrThrow({
      where: { taskId: failing.id, status: 'failed' },
    });
    assert.equal(failingRun.error, '任务执行失败');
    const failingDetails = failingRun.details as { attempt: number; retryAt: string | null };
    assert.equal(failingDetails.attempt, 1);
    assert.equal(failingDetails.retryAt, failingRow.retryAt.toISOString());

    // 执行记录与任务视图不泄露密钥与上游地址
    const runs = await ctx.prisma.scheduledTaskRun.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(JSON.stringify(runs).includes(SCHED_API_KEY), false);
    assert.equal(JSON.stringify(runs).includes(upstream.baseUrl), false);
    const listText = await (await request(ctx, 'GET', '/scheduled-tasks', { cookie })).text();
    assert.equal(listText.includes(SCHED_API_KEY), false);
    assert.equal(listText.includes(upstream.baseUrl), false);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});
