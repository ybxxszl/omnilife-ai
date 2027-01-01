import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../../src/config';
import { JobsSchedulerService } from '../../src/jobs/jobs-scheduler.service';
import { JobsService } from '../../src/jobs/jobs.service';
import { ScheduledTasksService } from '../../src/jobs/scheduled-tasks.service';
import { PrismaService } from '../../src/prisma.service';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/omnilife_test',
  APP_ORIGIN: 'http://localhost:3000',
} as NodeJS.ProcessEnv;

interface JobRow {
  workspaceId: string;
  cursor: string | null;
}

function makeScheduler(options: {
  enabled?: boolean;
  hour?: number;
  jobs?: JobRow[];
  modelConfigured?: boolean;
  failWorkspaces?: string[];
  tasksFail?: boolean;
}) {
  const config = loadConfig({
    ...BASE_ENV,
    MEMORY_AUTOFILL_ENABLED: String(options.enabled ?? true),
    MEMORY_AUTOFILL_HOUR: String(options.hour ?? 1),
  });
  const jobRows = options.jobs ?? [{ workspaceId: 'personal', cursor: null }];
  let findManyCalls = 0;
  const prisma = {
    job: {
      findMany: async (): Promise<JobRow[]> => {
        findManyCalls += 1;
        return jobRows;
      },
    },
  } as unknown as PrismaService;
  const calls: { workspaceId: string; targetDate?: string; trigger?: string; now?: Date }[] = [];
  const jobs = {
    isAutofillEnabled: () => (options.enabled ?? true) && (options.modelConfigured ?? true),
    runDailyAutofill: async (
      workspaceId: string,
      opts: { targetDate?: string; trigger?: string; now?: Date } = {},
    ) => {
      calls.push({ workspaceId, targetDate: opts.targetDate, trigger: opts.trigger, now: opts.now });
      if ((options.failWorkspaces ?? []).includes(workspaceId)) throw new Error('boom');
      return {
        status: 'success',
        date: opts.targetDate ?? null,
        factsWritten: 0,
        factsSkipped: 0,
        pagesWritten: 0,
        pagesSkipped: 0,
        summary: 'ok',
      };
    },
  } as unknown as JobsService;
  const taskTicks: Date[] = [];
  const tasks = {
    runDueTasks: async (now: Date = new Date()) => {
      taskTicks.push(now);
      if (options.tasksFail) throw new Error('tasks boom');
    },
  } as unknown as ScheduledTasksService;
  return {
    scheduler: new JobsSchedulerService(config, prisma, jobs, tasks),
    calls,
    taskTicks,
    getFindManyCalls: () => findManyCalls,
  };
}

// 上海 2026-12-30 01:00 = UTC 2026-12-29 17:00
const AT_ONE_AM = new Date('2026-12-29T17:00:00Z');
// 上海 2026-12-30 00:30 = UTC 2026-12-29 16:30
const BEFORE_ONE_AM = new Date('2026-12-29T16:30:00Z');

test('调度器：未开启或模型不可用时不查询、不触发', async () => {
  const disabled = makeScheduler({ enabled: false });
  await disabled.scheduler.tick(AT_ONE_AM);
  assert.equal(disabled.calls.length, 0);
  assert.equal(disabled.getFindManyCalls(), 0);

  const noModel = makeScheduler({ modelConfigured: false });
  await noModel.scheduler.tick(AT_ONE_AM);
  assert.equal(noModel.calls.length, 0);
  assert.equal(noModel.getFindManyCalls(), 0);

  // stop/onModuleDestroy 在未启动时安全
  disabled.scheduler.stop();
  disabled.scheduler.onModuleDestroy();
});

test('调度器：未到配置小时不触发；到点后以昨天为目标日期触发一次', async () => {
  const before = makeScheduler({ hour: 1 });
  await before.scheduler.tick(BEFORE_ONE_AM);
  assert.equal(before.calls.length, 0);
  assert.equal(before.getFindManyCalls(), 0);

  const due = makeScheduler({ hour: 1 });
  await due.scheduler.tick(AT_ONE_AM);
  assert.equal(due.calls.length, 1);
  assert.equal(due.calls[0].workspaceId, 'personal');
  assert.equal(due.calls[0].targetDate, '2026-12-29');
  assert.equal(due.calls[0].trigger, 'schedule');
  assert.equal(due.calls[0].now, AT_ONE_AM);
});

test('调度器：游标已到昨天则跳过；多任务中单个失败不影响其余任务', async () => {
  const upToDate = makeScheduler({ jobs: [{ workspaceId: 'personal', cursor: '2026-12-29' }] });
  await upToDate.scheduler.tick(AT_ONE_AM);
  assert.equal(upToDate.calls.length, 0);

  const mixed = makeScheduler({
    jobs: [
      { workspaceId: 'personal', cursor: '2026-12-28' },
      { workspaceId: 'other', cursor: '2026-12-29' },
      { workspaceId: 'broken', cursor: null },
    ],
    failWorkspaces: ['personal'],
  });
  await mixed.scheduler.tick(AT_ONE_AM);
  assert.deepEqual(mixed.calls.map((call) => call.workspaceId), ['personal', 'broken']);
  assert.equal(mixed.calls[1].targetDate, '2026-12-29');
});

test('调度器：自动填充未开启时仍执行用户定时任务检查；定时任务检查异常不影响调度器', async () => {
  const disabled = makeScheduler({ enabled: false });
  await disabled.scheduler.tick(AT_ONE_AM);
  assert.equal(disabled.calls.length, 0);
  assert.deepEqual(disabled.taskTicks, [AT_ONE_AM]);

  const failingTasks = makeScheduler({ enabled: false, tasksFail: true });
  await assert.doesNotReject(() => failingTasks.scheduler.tick(AT_ONE_AM));
  assert.equal(failingTasks.taskTicks.length, 1);
});

test('调度器：上一轮 tick 未结束时定时回调跳过本轮（防重入）', async () => {
  const built = makeScheduler({ enabled: false });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  built.scheduler.tick = async () => {
    calls += 1;
    await gate;
  };
  const first = built.scheduler.runScheduledTick();
  const second = built.scheduler.runScheduledTick();
  await second;
  assert.equal(calls, 1);
  release();
  await first;
  await built.scheduler.runScheduledTick();
  assert.equal(calls, 2);
});
