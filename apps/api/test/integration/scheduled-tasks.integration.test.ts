import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { JobsSchedulerService } from '../../src/jobs/jobs-scheduler.service';
import { shanghaiYesterdayDateString } from '../../src/jobs/memory-autofill';
import { createScheduledTaskLeaseKeeper } from '../../src/jobs/scheduled-tasks.service';
import { cookiePair, loginAsAdmin, request, resetDatabase, startTestApp, TestContext } from './helpers';

interface UpstreamMessage {
  role: string;
  content: string;
}

interface UpstreamBody {
  model?: string;
  messages?: UpstreamMessage[];
  stream?: boolean;
  max_tokens?: number;
  temperature?: number;
  tools?: unknown;
}

interface RecordedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: UpstreamBody | null;
}

type CompleteMode = 'ok' | 'http-500';

interface FakeUpstream {
  baseUrl: string;
  state: { completeText: string; completeMode: CompleteMode; chatText: string; delayMs: number; requests: RecordedRequest[] };
  close(): Promise<void>;
}

async function startFakeUpstream(): Promise<FakeUpstream> {
  const state = {
    completeText: '定时任务回复：今天也要好好吃饭。',
    completeMode: 'ok' as CompleteMode,
    chatText: '好的',
    delayMs: 0,
    requests: [] as RecordedRequest[],
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body: UpstreamBody | null = null;
      try {
        body = raw ? (JSON.parse(raw) as UpstreamBody) : null;
      } catch {
        body = null;
      }
      state.requests.push({ url: req.url ?? '', headers: req.headers, body });
      if (body?.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: state.chatText } }] })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      if (state.completeMode === 'http-500') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"error":"upstream leaked body sk-sched-secret-12345678"}');
        return;
      }
      const respond = () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: state.completeText } }] }));
      };
      if (state.delayMs > 0) setTimeout(respond, state.delayMs);
      else respond();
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

const SCHED_API_KEY = 'sk-sched-secret-12345678';

const EMPTY_MODEL_ENV: Record<string, string> = {
  MODEL_BASE_URL: '',
  MODEL_API_KEY: '',
  MODEL_NAME: '',
  MODEL_FALLBACK_BASE_URL: '',
  MODEL_FALLBACK_API_KEY: '',
  MODEL_FALLBACK_NAME: '',
};

function modelEnv(upstream: FakeUpstream): Record<string, string> {
  return {
    MODEL_BASE_URL: upstream.baseUrl,
    MODEL_API_KEY: SCHED_API_KEY,
    MODEL_NAME: 'sched-model',
    MODEL_FALLBACK_BASE_URL: '',
    MODEL_FALLBACK_API_KEY: '',
    MODEL_FALLBACK_NAME: '',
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
}

interface InboxItemView {
  id: string;
  title: string;
  content: string;
  taskId: string | null;
  taskName: string | null;
  runId: string | null;
  readAt: string | null;
  createdAt: string;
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

test('场景 1（定时任务 CRUD、校验、nextRunAt、Origin 与空间隔离）', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    const coder = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'coder' } });

    // 未登录 401
    for (const [method, endpoint] of [
      ['GET', '/scheduled-tasks'],
      ['POST', '/scheduled-tasks'],
      ['PATCH', '/scheduled-tasks/x'],
      ['DELETE', '/scheduled-tasks/x'],
      ['POST', '/scheduled-tasks/x/run'],
      ['GET', '/scheduled-tasks/x/runs'],
    ] as const) {
      const res = await request(ctx, method, endpoint, method === 'GET' ? {} : { body: {} });
      assert.equal(res.status, 401, `${method} ${endpoint} 应 401`);
    }

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const empty = await request(ctx, 'GET', '/scheduled-tasks', { cookie });
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { tasks: [] });

    // 非法创建入参统一 400 VALIDATION_ERROR
    const invalidBodies: unknown[] = [
      {},
      [],
      { name: '', prompt: 'x', schedule: '0 8 * * *' },
      { name: 'a'.repeat(51), prompt: 'x', schedule: '0 8 * * *' },
      { name: '每日\n简报', prompt: 'x', schedule: '0 8 * * *' },
      { name: '简报', prompt: '   ', schedule: '0 8 * * *' },
      { name: '简报', prompt: 'a'.repeat(2001), schedule: '0 8 * * *' },
      { name: '简报', prompt: '含\u0000控制字符', schedule: '0 8 * * *' },
      { name: '简报', prompt: 'x', schedule: 'bad' },
      { name: '简报', prompt: 'x', schedule: '0 8 * *' },
      { name: '简报', prompt: 'x', schedule: '0 8 * * *', timezone: 'America/New_York' },
      { name: '简报', prompt: 'x', schedule: '0 8 * * *', delivery: 'email' },
      { name: '简报', prompt: 'x', schedule: '0 8 * * *', enabled: 'true' },
      { name: '简报', prompt: 'x', schedule: '0 8 * * *', agentId: 'not-exist' },
      { name: '简报', prompt: 'x', schedule: '0 0 31 2 *' },
    ];
    for (const body of invalidBodies) {
      const res = await request(ctx, 'POST', '/scheduled-tasks', { cookie, body });
      assert.equal(res.status, 400, `应 400：${JSON.stringify(body).slice(0, 80)}`);
      const payload = (await res.json()) as { code: string };
      assert.equal(payload.code, 'VALIDATION_ERROR');
    }
    assert.equal(await ctx.prisma.scheduledTask.count(), 0);

    // 非法 Origin 403，不创建
    const badOrigin = await request(ctx, 'POST', '/scheduled-tasks', {
      cookie,
      origin: 'http://evil.example',
      body: { name: '每日简报', prompt: '总结昨天的工作', schedule: '0 8 * * *' },
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(((await badOrigin.json()) as { code: string }).code, 'FORBIDDEN_ORIGIN');
    assert.equal(await ctx.prisma.scheduledTask.count(), 0);

    // 最小创建：默认助手、Asia/Shanghai、delivery=none、enabled=true，nextRunAt 为下一个本地 08:00
    const first = await createTask(ctx, cookie, { name: ' 每日简报 ', prompt: ' 总结昨天的工作\n列出三个重点 ', schedule: '0  8 * * *' });
    assert.equal(first.name, '每日简报');
    assert.equal(first.prompt, '总结昨天的工作\n列出三个重点');
    assert.equal(first.schedule, '0 8 * * *');
    assert.equal(first.agentId, main.id);
    assert.equal(first.agent.slug, 'main');
    assert.equal(first.timezone, 'Asia/Shanghai');
    assert.equal(first.delivery, 'none');
    assert.equal(first.enabled, true);
    assert.equal(first.lastRunAt, null);
    assert.equal(first.lastRun, null);
    assert.ok(first.nextRunAt);
    const nextLocal = new Date(Date.parse(first.nextRunAt!) + 8 * 3600_000);
    assert.equal(nextLocal.getUTCHours(), 8);
    assert.equal(nextLocal.getUTCMinutes(), 0);
    assert.ok(Date.parse(first.nextRunAt!) > Date.now());

    // 完整创建：指定助手、UTC、inbox、停用时不计算 nextRunAt
    const second = await createTask(ctx, cookie, {
      name: '代码巡检',
      prompt: '检查仓库里的待办',
      schedule: '*/30 * * * *',
      timezone: 'UTC',
      delivery: 'inbox',
      agentId: coder.id,
      enabled: false,
    });
    assert.equal(second.agentId, coder.id);
    assert.equal(second.timezone, 'UTC');
    assert.equal(second.delivery, 'inbox');
    assert.equal(second.enabled, false);
    assert.equal(second.nextRunAt, null);

    // 列表按创建时间倒序
    const list = await request(ctx, 'GET', '/scheduled-tasks', { cookie });
    assert.equal(list.status, 200);
    const listed = ((await list.json()) as { tasks: TaskView[] }).tasks;
    assert.deepEqual(
      listed.map((task) => task.name),
      ['代码巡检', '每日简报'],
    );

    // 部分更新：名称/指令/投递方式；启用后重算 nextRunAt；改时区重算
    const patched = await request(ctx, 'PATCH', `/scheduled-tasks/${second.id}`, {
      cookie,
      body: { name: '代码巡检（早）', prompt: '检查仓库里的待办与告警', delivery: 'none', enabled: true },
    });
    assert.equal(patched.status, 200);
    const enabledTask = ((await patched.json()) as { task: TaskView }).task;
    assert.equal(enabledTask.name, '代码巡检（早）');
    assert.equal(enabledTask.prompt, '检查仓库里的待办与告警');
    assert.equal(enabledTask.delivery, 'none');
    assert.equal(enabledTask.enabled, true);
    assert.ok(enabledTask.nextRunAt);
    const utcNext = new Date(enabledTask.nextRunAt!);
    assert.equal(utcNext.getUTCMinutes() % 30, 0);
    assert.ok(utcNext.getTime() > Date.now());

    const timezoneChanged = await request(ctx, 'PATCH', `/scheduled-tasks/${second.id}`, {
      cookie,
      body: { schedule: '0 9 * * *', timezone: 'Asia/Shanghai' },
    });
    const tzTask = ((await timezoneChanged.json()) as { task: TaskView }).task;
    const tzNext = new Date(Date.parse(tzTask.nextRunAt!) + 8 * 3600_000);
    assert.equal(tzNext.getUTCHours(), 9);
    assert.equal(tzTask.timezone, 'Asia/Shanghai');

    const disabled = await request(ctx, 'PATCH', `/scheduled-tasks/${second.id}`, {
      cookie,
      body: { enabled: false },
    });
    const disabledTask = ((await disabled.json()) as { task: TaskView }).task;
    assert.equal(disabledTask.enabled, false);
    assert.equal(disabledTask.nextRunAt, null);

    // 更新校验与 404、非法 Origin
    for (const body of [{ schedule: 'bad' }, { enabled: 'yes' }, { agentId: 'nope' }, { name: '' }, []]) {
      const res = await request(ctx, 'PATCH', `/scheduled-tasks/${second.id}`, { cookie, body });
      assert.equal(res.status, 400, `应 400：${JSON.stringify(body)}`);
    }
    const badOriginPatch = await request(ctx, 'PATCH', `/scheduled-tasks/${second.id}`, {
      cookie,
      origin: 'http://evil.example',
      body: { name: '被篡改' },
    });
    assert.equal(badOriginPatch.status, 403);
    assert.equal(
      (await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: second.id } })).name,
      '代码巡检（早）',
    );
    const missing = await request(ctx, 'PATCH', '/scheduled-tasks/not-exist', { cookie, body: { name: 'x' } });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { code: string }).code, 'NOT_FOUND');

    // 停用助手不可被指定
    await ctx.prisma.agent.update({ where: { id: coder.id }, data: { enabled: false } });
    const disabledAgent = await request(ctx, 'PATCH', `/scheduled-tasks/${second.id}`, {
      cookie,
      body: { agentId: coder.id },
    });
    assert.equal(disabledAgent.status, 400);
    await ctx.prisma.agent.update({ where: { id: coder.id }, data: { enabled: true } });

    // 空间隔离：他空间任务不出现在列表，且不可更新/删除/触发/查执行记录
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherAgent = await ctx.prisma.agent.create({
      data: { workspaceId: 'other', slug: 'other-main', name: '别的助手', emoji: '🧪', theme: '别的定位' },
    });
    const otherTask = await ctx.prisma.scheduledTask.create({
      data: {
        workspaceId: 'other',
        name: '别人的任务',
        prompt: '别人的指令',
        agentId: otherAgent.id,
        schedule: '0 8 * * *',
        timezone: 'Asia/Shanghai',
      },
    });
    const listAfterOther = await request(ctx, 'GET', '/scheduled-tasks', { cookie });
    assert.equal(
      ((await listAfterOther.json()) as { tasks: TaskView[] }).tasks.some((task) => task.id === otherTask.id),
      false,
    );
    for (const [method, endpoint, body] of [
      ['PATCH', `/scheduled-tasks/${otherTask.id}`, { name: '篡改' }],
      ['DELETE', `/scheduled-tasks/${otherTask.id}`, undefined],
      ['POST', `/scheduled-tasks/${otherTask.id}/run`, undefined],
      ['GET', `/scheduled-tasks/${otherTask.id}/runs`, undefined],
    ] as const) {
      const res = await request(ctx, method, endpoint, { cookie, body });
      assert.equal(res.status, 404, `${method} ${endpoint} 应 404`);
    }
    assert.equal(
      (await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: otherTask.id } })).name,
      '别人的任务',
    );

    // 删除：204，再次删除 404；非法 Origin 403
    const badOriginDelete = await request(ctx, 'DELETE', `/scheduled-tasks/${first.id}`, {
      cookie,
      origin: 'http://evil.example',
    });
    assert.equal(badOriginDelete.status, 403);
    const removed = await request(ctx, 'DELETE', `/scheduled-tasks/${first.id}`, { cookie });
    assert.equal(removed.status, 204);
    const removedAgain = await request(ctx, 'DELETE', `/scheduled-tasks/${first.id}`, { cookie });
    assert.equal(removedAgain.status, 404);
  } finally {
    await ctx.close();
  }
});

test('场景 3 + 4（手动触发、隔离会话、定时 tick、租约互斥、单条失败隔离与手动重试）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp(modelEnv(upstream));
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    const coder = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'coder' } });

    const task = await createTask(ctx, cookie, {
      name: '每日简报',
      prompt: '总结昨天的工作，列出今天三个重点。',
      schedule: '0 8 * * *',
      delivery: 'inbox',
    });
    const originalNextRunAt = task.nextRunAt;

    // 手动触发：同步返回执行记录与任务最新状态
    const runRes = await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie });
    assert.equal(runRes.status, 200);
    const runBody = (await runRes.json()) as { run: TaskRunView; task: TaskView };
    assert.equal(runBody.run.status, 'success');
    assert.equal(runBody.run.trigger, 'manual');
    assert.equal(runBody.run.taskId, task.id);
    assert.equal(runBody.run.summary, '已生成回复（16 字），已投递到收件箱');
    assert.equal(runBody.run.error, null);
    assert.ok(runBody.run.finishedAt);
    assert.ok(runBody.run.conversationId);
    assert.ok(runBody.run.inboxItemId);
    assert.ok(runBody.task.lastRunAt);
    assert.equal(runBody.task.lastRun?.id, runBody.run.id);
    // 手动触发不推进下次执行时间
    assert.equal(runBody.task.nextRunAt, originalNextRunAt);

    // 隔离会话与消息
    const conversation = await ctx.prisma.conversation.findUniqueOrThrow({
      where: { id: runBody.run.conversationId! },
      include: { messages: { orderBy: [{ createdAt: 'asc' }] } },
    });
    assert.equal(conversation.isolated, true);
    assert.equal(conversation.title, '定时任务：每日简报');
    assert.equal(conversation.agentId, main.id);
    assert.equal(conversation.workspaceId, 'personal');
    assert.deepEqual(
      conversation.messages.map((message) => ({ role: message.role, content: message.content })),
      [
        { role: 'user', content: '总结昨天的工作，列出今天三个重点。' },
        { role: 'assistant', content: '定时任务回复：今天也要好好吃饭。' },
      ],
    );

    // 上游请求：非流式补全，系统上下文含助手人格与用户画像，不发送工具
    const upstreamRequest = upstream.state.requests.at(-1);
    assert.ok(upstreamRequest);
    assert.equal(upstreamRequest.body?.stream, false);
    assert.equal(upstreamRequest.body?.model, 'sched-model');
    assert.equal(upstreamRequest.headers.authorization, `Bearer ${SCHED_API_KEY}`);
    const upstreamMessages = upstreamRequest.body?.messages ?? [];
    assert.equal(upstreamMessages.length, 2);
    assert.equal(upstreamMessages[0].role, 'system');
    assert.match(upstreamMessages[0].content, /# 平台规则/);
    assert.match(upstreamMessages[0].content, /# 当前助手：豆沙包/);
    assert.match(upstreamMessages[0].content, /# 用户画像/);
    assert.equal(upstreamMessages[1].role, 'user');
    assert.equal(upstreamMessages[1].content, '总结昨天的工作，列出今天三个重点。');
    assert.equal(upstreamRequest.body?.tools, undefined);

    // 收件箱条目
    const inboxItem = await ctx.prisma.inboxItem.findUniqueOrThrow({ where: { id: runBody.run.inboxItemId! } });
    assert.equal(inboxItem.workspaceId, 'personal');
    assert.equal(inboxItem.taskId, task.id);
    assert.equal(inboxItem.runId, runBody.run.id);
    assert.equal(inboxItem.title, '定时任务：每日简报');
    assert.equal(inboxItem.content, '定时任务回复：今天也要好好吃饭。');
    assert.equal(inboxItem.readAt, null);

    // 用户会话列表与整包导出不包含隔离会话；普通会话照常出现；隔离会话仍可按 id 读取
    const normalRes = await request(ctx, 'POST', '/conversations', { cookie, body: { agentId: main.id } });
    const normalId = ((await normalRes.json()) as { conversation: { id: string } }).conversation.id;
    const listRes = await request(ctx, 'GET', '/conversations', { cookie });
    const listedIds = ((await listRes.json()) as { conversations: { id: string }[] }).conversations.map((c) => c.id);
    assert.equal(listedIds.includes(normalId), true);
    assert.equal(listedIds.includes(conversation.id), false);
    const exportAll = await request(ctx, 'GET', '/conversations/export', { cookie });
    assert.equal(exportAll.status, 200);
    const exportBody = (await exportAll.json()) as { files: { path: string; content: string }[]; summary: { conversations: number } };
    assert.equal(exportBody.summary.conversations, 1);
    assert.equal(exportBody.files.some((file) => file.path.includes(conversation.id.slice(0, 8))), false);
    assert.equal(exportBody.files.some((file) => file.path.includes(normalId.slice(0, 8))), true);
    const isolatedDetail = await request(ctx, 'GET', `/conversations/${conversation.id}`, { cookie });
    assert.equal(isolatedDetail.status, 200);

    // 投递方式 none：只记录不投递
    const silent = await createTask(ctx, cookie, {
      name: '静默任务',
      prompt: '只记录结果',
      schedule: '0 8 * * *',
      delivery: 'none',
    });
    const silentRun = (await (
      await request(ctx, 'POST', `/scheduled-tasks/${silent.id}/run`, { cookie })
    ).json()) as { run: TaskRunView };
    assert.equal(silentRun.run.status, 'success');
    assert.equal(silentRun.run.summary, '已生成回复（16 字）');
    assert.equal(silentRun.run.inboxItemId, null);
    assert.equal(await ctx.prisma.inboxItem.count({ where: { workspaceId: 'personal' } }), 1);

    // 执行记录查询：倒序与 limit 校验
    const runsRes = await request(ctx, 'GET', `/scheduled-tasks/${task.id}/runs?limit=5`, { cookie });
    assert.equal(runsRes.status, 200);
    assert.deepEqual(
      ((await runsRes.json()) as { runs: TaskRunView[] }).runs.map((item) => item.id),
      [runBody.run.id],
    );
    assert.equal((await request(ctx, 'GET', `/scheduled-tasks/${task.id}/runs?limit=0`, { cookie })).status, 400);
    assert.equal((await request(ctx, 'GET', `/scheduled-tasks/${task.id}/runs?limit=101`, { cookie })).status, 400);

    // 定时调度 tick：到期任务按 schedule 触发并推进 nextRunAt
    const scheduler = ctx.app.get(JobsSchedulerService);
    const past = new Date(Date.now() - 60_000);
    await ctx.prisma.scheduledTask.update({ where: { id: task.id }, data: { nextRunAt: past } });
    const tickNow = new Date();
    await scheduler.tick(tickNow);
    const scheduledRuns = await ctx.prisma.scheduledTaskRun.findMany({
      where: { taskId: task.id, trigger: 'schedule' },
      orderBy: [{ startedAt: 'desc' }],
    });
    assert.equal(scheduledRuns.length, 1);
    assert.equal(scheduledRuns[0].status, 'success');
    assert.equal(scheduledRuns[0].summary, '已生成回复（16 字），已投递到收件箱');
    const afterTick = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.ok(afterTick.nextRunAt && afterTick.nextRunAt.getTime() > tickNow.getTime());
    assert.equal(await ctx.prisma.inboxItem.count({ where: { workspaceId: 'personal' } }), 2);
    const isolatedCount = await ctx.prisma.conversation.count({ where: { workspaceId: 'personal', isolated: true } });
    assert.equal(isolatedCount, 3);

    // 租约互斥（D-073）：定时触发遇到租约被占用时静默跳过——不记跳过执行记录、不推进 nextRunAt（保留到期状态），锁保持不动
    const lockedUntil = new Date(Date.now() + 5 * 60_000);
    await ctx.prisma.scheduledTask.update({
      where: { id: task.id },
      data: { lockedUntil, nextRunAt: past },
    });
    const runsBeforeLockedTick = await ctx.prisma.scheduledTaskRun.count({ where: { taskId: task.id } });
    await scheduler.tick(new Date());
    assert.equal(await ctx.prisma.scheduledTaskRun.count({ where: { taskId: task.id } }), runsBeforeLockedTick);
    assert.equal(await ctx.prisma.scheduledTaskRun.count({ where: { taskId: task.id, status: 'skipped' } }), 0);
    const afterLockedTick = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(afterLockedTick.lockedUntil?.toISOString(), lockedUntil.toISOString());
    assert.equal(afterLockedTick.nextRunAt?.toISOString(), past.toISOString());
    assert.equal(await ctx.prisma.conversation.count({ where: { workspaceId: 'personal', isolated: true } }), 3);
    // 手动触发租约冲突仍记 skipped「任务正在执行，跳过」并返回
    const manualConflictRes = await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie });
    assert.equal(manualConflictRes.status, 200);
    const manualConflictBody = (await manualConflictRes.json()) as { run: TaskRunView };
    assert.equal(manualConflictBody.run.status, 'skipped');
    assert.equal(manualConflictBody.run.summary, '任务正在执行，跳过');
    assert.equal(manualConflictBody.run.trigger, 'manual');
    const afterManualConflict = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(afterManualConflict.lockedUntil?.toISOString(), lockedUntil.toISOString());
    assert.equal(afterManualConflict.nextRunAt?.toISOString(), past.toISOString());

    // 停用的到期任务不执行
    const disabledTask = await createTask(ctx, cookie, {
      name: '停用任务',
      prompt: '不应执行',
      schedule: '0 8 * * *',
      delivery: 'inbox',
      enabled: false,
    });
    await ctx.prisma.scheduledTask.update({ where: { id: disabledTask.id }, data: { nextRunAt: past } });
    await scheduler.tick(new Date());
    assert.equal(await ctx.prisma.scheduledTaskRun.count({ where: { taskId: disabledTask.id } }), 0);

    // 多任务中单条失败不影响其他任务：停用助手导致任务失败，另一条照常成功
    const failingTask = await createTask(ctx, cookie, {
      name: '代码巡检',
      prompt: '检查待办',
      schedule: '0 8 * * *',
      delivery: 'inbox',
      agentId: coder.id,
    });
    await ctx.prisma.agent.update({ where: { id: coder.id }, data: { enabled: false } });
    await ctx.prisma.scheduledTask.updateMany({
      where: { id: { in: [task.id, failingTask.id] } },
      data: { nextRunAt: past, lockedUntil: null },
    });
    const inboxBefore = await ctx.prisma.inboxItem.count({ where: { workspaceId: 'personal' } });
    await scheduler.tick(new Date());
    const failedRun = await ctx.prisma.scheduledTaskRun.findFirstOrThrow({
      where: { taskId: failingTask.id, status: 'failed' },
    });
    assert.equal(failedRun.error, '任务执行失败');
    assert.equal(failedRun.inboxItemId, null);
    const failedTaskRow = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: failingTask.id } });
    assert.ok(failedTaskRow.lastRunAt);
    assert.ok(failedTaskRow.nextRunAt && failedTaskRow.nextRunAt.getTime() > Date.now());
    assert.equal(await ctx.prisma.inboxItem.count({ where: { workspaceId: 'personal' } }), inboxBefore + 1);

    // 失败重试：恢复助手后手动触发一次即成功并投递
    await ctx.prisma.agent.update({ where: { id: coder.id }, data: { enabled: true } });
    const retryRes = await request(ctx, 'POST', `/scheduled-tasks/${failingTask.id}/run`, { cookie });
    assert.equal(retryRes.status, 200);
    const retryBody = (await retryRes.json()) as { run: TaskRunView };
    assert.equal(retryBody.run.status, 'success');
    assert.equal(retryBody.run.trigger, 'manual');
    assert.ok(retryBody.run.inboxItemId);
    assert.equal(await ctx.prisma.inboxItem.count({ where: { workspaceId: 'personal' } }), inboxBefore + 2);

    // 执行记录不泄露密钥与上游地址
    const allRuns = await ctx.prisma.scheduledTaskRun.findMany({ where: { workspaceId: 'personal' } });
    assert.equal(JSON.stringify(allRuns).includes(SCHED_API_KEY), false);
    assert.equal(JSON.stringify(allRuns).includes(upstream.baseUrl), false);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 5（站内收件箱：列表、未读数、标为已读、全部已读、删除任务保留与隔离）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctx = await startTestApp(modelEnv(upstream));
  try {
    // 未登录 401
    for (const [method, endpoint] of [
      ['GET', '/inbox'],
      ['GET', '/inbox/unread-count'],
      ['POST', '/inbox/read-all'],
      ['POST', '/inbox/x/read'],
    ] as const) {
      const res = await request(ctx, method, endpoint, method === 'GET' ? {} : {});
      assert.equal(res.status, 401, `${method} ${endpoint} 应 401`);
    }

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    assert.deepEqual(await (await request(ctx, 'GET', '/inbox', { cookie })).json(), {
      items: [],
      unreadCount: 0,
      nextCursor: null,
    });
    assert.deepEqual(await (await request(ctx, 'GET', '/inbox/unread-count', { cookie })).json(), { unreadCount: 0 });

    const task = await createTask(ctx, cookie, {
      name: '每日简报',
      prompt: '总结昨天',
      schedule: '0 8 * * *',
      delivery: 'inbox',
    });
    upstream.state.completeText = '第一条简报内容';
    const firstRun = (await (
      await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie })
    ).json()) as { run: TaskRunView };
    upstream.state.completeText = '第二条简报内容';
    const secondRun = (await (
      await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie })
    ).json()) as { run: TaskRunView };

    const listRes = await request(ctx, 'GET', '/inbox', { cookie });
    assert.equal(listRes.status, 200);
    const listed = (await listRes.json()) as { items: InboxItemView[]; unreadCount: number };
    assert.equal(listed.unreadCount, 2);
    assert.deepEqual(
      listed.items.map((item) => item.content),
      ['第二条简报内容', '第一条简报内容'],
    );
    const newest = listed.items[0];
    assert.equal(newest.title, '定时任务：每日简报');
    assert.equal(newest.taskId, task.id);
    assert.equal(newest.taskName, '每日简报');
    assert.equal(newest.runId, secondRun.run.id);
    assert.equal(newest.readAt, null);
    assert.ok(!Number.isNaN(Date.parse(newest.createdAt)));

    // 仅未读与 limit
    const unreadOnly = (await (await request(ctx, 'GET', '/inbox?unread=true', { cookie })).json()) as {
      items: InboxItemView[];
      unreadCount: number;
    };
    assert.equal(unreadOnly.items.length, 2);
    const limited = (await (await request(ctx, 'GET', '/inbox?limit=1', { cookie })).json()) as {
      items: InboxItemView[];
      unreadCount: number;
    };
    assert.equal(limited.items.length, 1);
    assert.equal(limited.unreadCount, 2);
    for (const query of ['limit=0', 'limit=101', 'limit=abc', 'unread=yes']) {
      const res = await request(ctx, 'GET', `/inbox?${query}`, { cookie });
      assert.equal(res.status, 400, `${query} 应 400`);
    }

    // 标为已读：幂等
    const readRes = await request(ctx, 'POST', `/inbox/${newest.id}/read`, { cookie });
    assert.equal(readRes.status, 200);
    const readBody = (await readRes.json()) as { item: InboxItemView };
    assert.ok(readBody.item.readAt);
    const readAgain = await request(ctx, 'POST', `/inbox/${newest.id}/read`, { cookie });
    assert.equal(readAgain.status, 200);
    assert.equal(((await readAgain.json()) as { item: InboxItemView }).item.readAt, readBody.item.readAt);
    assert.deepEqual(await (await request(ctx, 'GET', '/inbox/unread-count', { cookie })).json(), { unreadCount: 1 });
    assert.equal(
      ((await (await request(ctx, 'GET', '/inbox?unread=true', { cookie })).json()) as { items: InboxItemView[] }).items.length,
      1,
    );

    // 非法 Origin 403
    const badOrigin = await request(ctx, 'POST', `/inbox/${listed.items[1].id}/read`, {
      cookie,
      origin: 'http://evil.example',
    });
    assert.equal(badOrigin.status, 403);
    assert.equal((await ctx.prisma.inboxItem.findUniqueOrThrow({ where: { id: listed.items[1].id } })).readAt, null);

    // 全部已读
    const readAll = await request(ctx, 'POST', '/inbox/read-all', { cookie });
    assert.equal(readAll.status, 200);
    assert.deepEqual(await readAll.json(), { updated: 1, unreadCount: 0 });
    assert.deepEqual(await (await request(ctx, 'GET', '/inbox/unread-count', { cookie })).json(), { unreadCount: 0 });
    const readAllAgain = await request(ctx, 'POST', '/inbox/read-all', { cookie });
    assert.deepEqual(await readAllAgain.json(), { updated: 0, unreadCount: 0 });

    // 不存在 404
    const missing = await request(ctx, 'POST', '/inbox/not-exist/read', { cookie });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { code: string }).code, 'NOT_FOUND');

    // 空间隔离
    await ctx.prisma.workspace.create({ data: { id: 'other', name: '另一个空间' } });
    const otherItem = await ctx.prisma.inboxItem.create({
      data: { workspaceId: 'other', title: '别人的收件箱', content: '别人的内容' },
    });
    const personalList = (await (await request(ctx, 'GET', '/inbox', { cookie })).json()) as { items: InboxItemView[] };
    assert.equal(personalList.items.some((item) => item.id === otherItem.id), false);
    const otherRead = await request(ctx, 'POST', `/inbox/${otherItem.id}/read`, { cookie });
    assert.equal(otherRead.status, 404);
    assert.equal((await ctx.prisma.inboxItem.findUniqueOrThrow({ where: { id: otherItem.id } })).readAt, null);

    // 删除任务：执行记录级联删除，收件箱条目保留且任务与执行关联置空
    const removed = await request(ctx, 'DELETE', `/scheduled-tasks/${task.id}`, { cookie });
    assert.equal(removed.status, 204);
    assert.equal(await ctx.prisma.scheduledTaskRun.count({ where: { taskId: task.id } }), 0);
    const afterDelete = (await (await request(ctx, 'GET', '/inbox', { cookie })).json()) as {
      items: InboxItemView[];
      unreadCount: number;
    };
    assert.equal(afterDelete.items.length, 2);
    assert.equal(afterDelete.unreadCount, 0);
    assert.equal(afterDelete.items[0].taskId, null);
    assert.equal(afterDelete.items[0].runId, null);
    assert.equal(afterDelete.items[0].taskName, null);
    assert.equal(afterDelete.items[0].content, '第二条简报内容');
    assert.ok(firstRun.run.id && secondRun.run.id);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 6（失败与降级：未配置模型跳过、上游失败脱敏不投递、空回复失败、手动重试成功）', async () => {
  await resetDatabase();
  // 未配置模型：跳过并记执行记录，不创建会话、不投递
  const noModel = await startTestApp(EMPTY_MODEL_ENV);
  try {
    const login = await loginAsAdmin(noModel);
    const cookie = cookiePair(login.setCookie);
    const task = await createTask(noModel, cookie, {
      name: '无模型任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      delivery: 'inbox',
    });
    const res = await request(noModel, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { run: TaskRunView; task: TaskView };
    assert.equal(body.run.status, 'skipped');
    assert.equal(body.run.summary, '未配置模型，已跳过');
    assert.equal(body.run.trigger, 'manual');
    assert.equal(body.run.conversationId, null);
    assert.equal(body.run.inboxItemId, null);
    assert.equal(await noModel.prisma.conversation.count(), 0);
    assert.equal(await noModel.prisma.inboxItem.count(), 0);
    assert.equal(await noModel.prisma.scheduledTaskRun.count({ where: { taskId: task.id } }), 1);
  } finally {
    await noModel.close();
  }

  // 上游失败：记失败并脱敏、不投递；恢复后手动触发即成功
  await resetDatabase();
  const upstream = await startFakeUpstream();
  upstream.state.completeMode = 'http-500';
  const ctx = await startTestApp(modelEnv(upstream));
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const task = await createTask(ctx, cookie, {
      name: '失败任务',
      prompt: '总结一下',
      schedule: '0 8 * * *',
      delivery: 'inbox',
    });
    const res = await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(text.includes(SCHED_API_KEY), false);
    assert.equal(text.includes(upstream.baseUrl), false);
    assert.equal(text.includes('leaked body'), false);
    const body = JSON.parse(text) as { run: TaskRunView; task: TaskView };
    assert.equal(body.run.status, 'failed');
    assert.equal(body.run.error, '模型服务返回错误（HTTP 500）');
    assert.equal(body.run.inboxItemId, null);
    assert.ok(body.task.lastRunAt);
    assert.equal(await ctx.prisma.inboxItem.count(), 0);
    const stored = await ctx.prisma.scheduledTaskRun.findMany({ where: { taskId: task.id } });
    assert.equal(stored.length, 1);
    assert.equal(JSON.stringify(stored).includes(SCHED_API_KEY), false);
    assert.equal(JSON.stringify(stored).includes('leaked body'), false);

    // 空回复按失败处理，不投递
    upstream.state.completeMode = 'ok';
    upstream.state.completeText = '   ';
    const emptyRes = await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie });
    const emptyBody = (await emptyRes.json()) as { run: TaskRunView };
    assert.equal(emptyBody.run.status, 'failed');
    // 网关对空回复抛出脱敏后的上游错误，按失败记录且不投递
    assert.equal(emptyBody.run.error, '模型服务未返回内容');
    assert.equal(await ctx.prisma.inboxItem.count(), 0);

    // 重试成功：手动触发一次即成功并投递
    upstream.state.completeText = '恢复后的回复';
    const retry = (await (
      await request(ctx, 'POST', `/scheduled-tasks/${task.id}/run`, { cookie })
    ).json()) as { run: TaskRunView };
    assert.equal(retry.run.status, 'success');
    assert.equal(retry.run.summary, '已生成回复（6 字），已投递到收件箱');
    assert.equal(await ctx.prisma.inboxItem.count(), 1);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 7（内置每日自动填充手动触发：成功推进游标、重复触发跳过、其余类型拒绝、鉴权与 Origin）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  upstream.state.completeText = JSON.stringify({ facts: ['用户喜欢手冲咖啡'], summary: '整理' });
  const ctx = await startTestApp(modelEnv(upstream));
  try {
    const main = await ctx.prisma.agent.findFirstOrThrow({ where: { workspaceId: 'personal', slug: 'main' } });
    const targetDate = shanghaiYesterdayDateString(new Date());
    await ctx.prisma.dailyNote.create({
      data: { workspaceId: 'personal', agentId: main.id, date: targetDate, content: '昨天完成了周报。' },
    });

    // 未登录 401
    const unauth = await request(ctx, 'POST', '/jobs/daily_autofill/run');
    assert.equal(unauth.status, 401);

    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);

    // 非法 Origin 403
    const badOrigin = await request(ctx, 'POST', '/jobs/daily_autofill/run', {
      cookie,
      origin: 'http://evil.example',
    });
    assert.equal(badOrigin.status, 403);

    // 记忆提炼为事件驱动，不接受手动触发；未知类型同样 400
    for (const type of ['memory_extract', 'unknown']) {
      const res = await request(ctx, 'POST', `/jobs/${type}/run`, { cookie });
      assert.equal(res.status, 400, `${type} 应 400`);
      assert.equal(((await res.json()) as { code: string }).code, 'VALIDATION_ERROR');
    }

    const runRes = await request(ctx, 'POST', '/jobs/daily_autofill/run', { cookie });
    assert.equal(runRes.status, 200);
    const runText = await runRes.text();
    assert.equal(runText.includes(SCHED_API_KEY), false);
    const runBody = JSON.parse(runText) as {
      outcome: { status: string; date: string; factsWritten: number; summary: string };
    };
    assert.equal(runBody.outcome.status, 'success');
    assert.equal(runBody.outcome.date, targetDate);
    assert.equal(runBody.outcome.factsWritten, 1);
    assert.equal(runBody.outcome.summary, '新增 1 条共享事实');

    const jobRun = await ctx.prisma.jobRun.findFirstOrThrow({
      where: { workspaceId: 'personal', job: { type: 'daily_autofill' }, trigger: 'manual' },
    });
    assert.equal(jobRun.status, 'success');
    assert.equal(jobRun.summary, '新增 1 条共享事实');
    const doc = await ctx.prisma.memoryDocument.findFirstOrThrow({
      where: { workspaceId: 'personal', sourceKey: 'auto-fill:shared' },
    });
    assert.equal(doc.kind, 'shared');
    assert.equal(doc.agentId, null);
    assert.match(doc.content, /用户喜欢手冲咖啡/);

    // 重复触发：游标已推进，记 skipped
    const again = (await (await request(ctx, 'POST', '/jobs/daily_autofill/run', { cookie })).json()) as {
      outcome: { status: string; summary: string };
    };
    assert.equal(again.outcome.status, 'skipped');
    assert.equal(again.outcome.summary, `已处理 ${targetDate}，跳过`);
  } finally {
    await ctx.close();
    await upstream.close();
  }
});

test('场景 8（多实例调度：两个调度器实例共享数据库时到期任务只执行一次且无跳过记录）', async () => {
  await resetDatabase();
  const upstream = await startFakeUpstream();
  const ctxA = await startTestApp(modelEnv(upstream));
  const ctxB = await startTestApp(modelEnv(upstream));
  let tickA: Promise<void> | null = null;
  try {
    const login = await loginAsAdmin(ctxA);
    const cookie = cookiePair(login.setCookie);
    const task = await createTask(ctxA, cookie, {
      name: '多实例任务',
      prompt: '检查多实例调度',
      schedule: '0 8 * * *',
      delivery: 'inbox',
    });
    const past = new Date(Date.now() - 60_000);
    await ctxA.prisma.scheduledTask.update({ where: { id: task.id }, data: { nextRunAt: past } });
    upstream.state.delayMs = 200;
    const schedulerA = ctxA.app.get(JobsSchedulerService);
    const schedulerB = ctxB.app.get(JobsSchedulerService);

    tickA = schedulerA.tick(new Date());
    // 等待实例 A 取得租约并进入模型调用
    const deadline = Date.now() + 3000;
    let lockedUntil: Date | null = null;
    while (Date.now() < deadline) {
      const row = await ctxA.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
      if (row.lockedUntil) {
        lockedUntil = row.lockedUntil;
        break;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(lockedUntil, '实例 A 应取得租约');

    // 实例 B 在 A 执行期间 tick：租约被占用，静默跳过（不记跳过记录、不推进 nextRunAt、不改租约）
    await schedulerB.tick(new Date());
    const during = await ctxA.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(during.lockedUntil?.toISOString(), lockedUntil.toISOString());
    assert.equal(during.nextRunAt?.toISOString(), past.toISOString());
    // 仅存在 A 正在执行的 running 记录，没有 B 写入的 skipped 记录
    const duringRuns = await ctxA.prisma.scheduledTaskRun.findMany({ where: { taskId: task.id } });
    assert.equal(duringRuns.length, 1);
    assert.equal(duringRuns[0].status, 'running');

    await tickA;
    const runs = await ctxA.prisma.scheduledTaskRun.findMany({ where: { taskId: task.id } });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'success');
    assert.equal(runs[0].trigger, 'schedule');
    const after = await ctxA.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(after.lockedUntil, null);
    assert.ok(after.nextRunAt && after.nextRunAt.getTime() > Date.now());
    assert.equal(await ctxA.prisma.inboxItem.count({ where: { workspaceId: 'personal' } }), 1);

    // 实例 B 再次 tick：nextRunAt 已推进，不重复执行
    await schedulerB.tick(new Date());
    assert.equal(await ctxA.prisma.scheduledTaskRun.count({ where: { taskId: task.id } }), 1);
  } finally {
    if (tickA) await tickA.catch(() => undefined);
    await ctxB.close();
    await ctxA.close();
    await upstream.close();
  }
});

test('场景 9（租约心跳：按当前租约值条件续期、丢失后停止且不误删其他实例租约）', async () => {
  await resetDatabase();
  const ctx = await startTestApp();
  try {
    const login = await loginAsAdmin(ctx);
    const cookie = cookiePair(login.setCookie);
    const task = await createTask(ctx, cookie, {
      name: '心跳任务',
      prompt: '检查租约心跳',
      schedule: '0 8 * * *',
      delivery: 'none',
    });
    const initialUntil = new Date(Date.now() + 5000);
    await ctx.prisma.scheduledTask.update({ where: { id: task.id }, data: { lockedUntil: initialUntil } });

    const keeper = createScheduledTaskLeaseKeeper(ctx.prisma, task.id, initialUntil, {
      leaseMs: 60_000,
      intervalMs: 10,
    });
    keeper.start();
    await new Promise<void>((resolve) => setTimeout(resolve, 60));
    await keeper.stop();
    assert.ok(keeper.until.getTime() > initialUntil.getTime(), '续期后租约截止时间应延后');
    const renewed = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(renewed.lockedUntil?.toISOString(), keeper.until.toISOString());
    // 按最终租约值释放
    const releaseOwn = await ctx.prisma.scheduledTask.updateMany({
      where: { id: task.id, lockedUntil: keeper.until },
      data: { lockedUntil: null },
    });
    assert.equal(releaseOwn.count, 1);

    // 模拟租约已被其他实例接管：陈旧持有者续期失败（onLost 告警）且不覆盖、不误删新租约
    const otherUntil = new Date(Date.now() + 120_000);
    await ctx.prisma.scheduledTask.update({ where: { id: task.id }, data: { lockedUntil: otherUntil } });
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((arg) => String(arg)).join(' '));
    };
    try {
      const stale = createScheduledTaskLeaseKeeper(ctx.prisma, task.id, initialUntil, {
        leaseMs: 60_000,
        intervalMs: 10,
      });
      stale.start();
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      await stale.stop();
      assert.equal(stale.until.toISOString(), initialUntil.toISOString());
      const afterStale = await ctx.prisma.scheduledTask.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(afterStale.lockedUntil?.toISOString(), otherUntil.toISOString());
      assert.equal(
        warnings.some((line) => line.includes('"event":"jobs.lease_lost"') && line.includes('"scope":"scheduled_task"')),
        true,
      );
      const staleRelease = await ctx.prisma.scheduledTask.updateMany({
        where: { id: task.id, lockedUntil: initialUntil },
        data: { lockedUntil: null },
      });
      assert.equal(staleRelease.count, 0);
      const releaseOther = await ctx.prisma.scheduledTask.updateMany({
        where: { id: task.id, lockedUntil: otherUntil },
        data: { lockedUntil: null },
      });
      assert.equal(releaseOther.count, 1);
    } finally {
      console.warn = originalWarn;
    }
  } finally {
    await ctx.close();
  }
});
