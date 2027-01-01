import { Inject, Injectable } from '@nestjs/common';
import { InboxItem, JobRunStatus, JobRunTrigger, Prisma, ScheduledTask, ScheduledTaskRun } from '@prisma/client';

import { buildSystemPrompt } from '../agents/agent-context';
import { AppConfig } from '../config';
import { internalError, notFound, validationError } from '../errors';
import { AiGateway } from '../gateway/ai-gateway';
import { MemoryService } from '../memory/memory.service';
import { PrismaService } from '../prisma.service';
import { SkillsService } from '../skills/skills.service';
import { APP_CONFIG } from '../tokens';
import { computeNextRunAt, SupportedTimezone, validateCronSchedule, validateTimezone } from './cron';
import { describeJobError } from './memory-autofill';
import {
  parseLimitParam,
  TASK_RUNS_DEFAULT_LIMIT,
  TASK_RUNS_MAX_LIMIT,
  validateTaskDelivery,
  validateTaskEnabled,
  validateTaskName,
  validateTaskPrompt,
} from './scheduled-tasks-input';

export type TaskDeliveryValue = 'none' | 'inbox';
export type TaskRunStatusValue = 'running' | 'success' | 'failed' | 'skipped';
export type TaskRunTriggerValue = 'event' | 'schedule' | 'manual';

export interface TaskRunView {
  id: string;
  taskId: string;
  status: TaskRunStatusValue;
  trigger: TaskRunTriggerValue;
  startedAt: string;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  conversationId: string | null;
  inboxItemId: string | null;
  details: unknown;
}

export interface TaskView {
  id: string;
  name: string;
  prompt: string;
  schedule: string;
  timezone: string;
  delivery: TaskDeliveryValue;
  enabled: boolean;
  agentId: string;
  agent: { id: string; slug: string; name: string; emoji: string };
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastRun: TaskRunView | null;
}

const LEASE_MS = 5 * 60 * 1000;
const TASK_REPLY_MAX_TOKENS = 1000;
const TASK_TEMPERATURE = 0.3;

function toRunView(run: ScheduledTaskRun): TaskRunView {
  return {
    id: run.id,
    taskId: run.taskId,
    status: run.status,
    trigger: run.trigger,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    summary: run.summary,
    error: run.error,
    conversationId: run.conversationId,
    inboxItemId: run.inboxItemId,
    details: run.details ?? null,
  };
}

type TaskWithAgent = ScheduledTask & { agent: { id: string; slug: string; name: string; emoji: string } };

function toTaskView(task: TaskWithAgent, lastRun: ScheduledTaskRun | null): TaskView {
  return {
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    schedule: task.schedule,
    timezone: task.timezone,
    delivery: task.delivery,
    enabled: task.enabled,
    agentId: task.agentId,
    agent: {
      id: task.agent.id,
      slug: task.agent.slug,
      name: task.agent.name,
      emoji: task.agent.emoji,
    },
    nextRunAt: task.nextRunAt ? task.nextRunAt.toISOString() : null,
    lastRunAt: task.lastRunAt ? task.lastRunAt.toISOString() : null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    lastRun: lastRun ? toRunView(lastRun) : null,
  };
}

function taskTitle(name: string): string {
  return `定时任务：${name}`;
}

function asPayload(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw validationError();
  return body as Record<string, unknown>;
}

/**
 * 用户自定义定时任务（D-063，REQ-20270101-scheduled-tasks）：
 * - CRUD 与手动触发；定时执行由 JobsSchedulerService.tick 调用 runDueTasks；
 * - 执行在隔离会话（Conversation.isolated=true）内完成，不污染用户会话列表与整包导出；
 * - 非流式生成，系统上下文复用助手人格 + 用户画像 + 记忆检索 + 技能注入，不启用工具调用；
 * - 投递方式 none 仅记录结果，inbox 同时写入站内收件箱；失败记脱敏错误且不投递。
 */
@Injectable()
export class ScheduledTasksService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: AiGateway,
    private readonly memory: MemoryService,
    private readonly skills: SkillsService,
  ) {}

  async listTasks(workspaceId: string): Promise<{ tasks: TaskView[] }> {
    const tasks = await this.prisma.scheduledTask.findMany({
      where: { workspaceId },
      include: { agent: { select: { id: true, slug: true, name: true, emoji: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const views: TaskView[] = [];
    for (const task of tasks) {
      const lastRun = await this.prisma.scheduledTaskRun.findFirst({
        where: { taskId: task.id },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      });
      views.push(toTaskView(task, lastRun));
    }
    return { tasks: views };
  }

  async createTask(workspaceId: string, body: unknown): Promise<{ task: TaskView }> {
    const payload = asPayload(body);
    const name = validateTaskName(payload.name);
    const prompt = validateTaskPrompt(payload.prompt);
    const schedule = validateCronSchedule(payload.schedule);
    if (!name || !prompt || !schedule) throw validationError();

    let timezone: SupportedTimezone = 'Asia/Shanghai';
    if (payload.timezone !== undefined) {
      const valid = validateTimezone(payload.timezone);
      if (!valid) throw validationError();
      timezone = valid;
    }
    let delivery: TaskDeliveryValue = 'none';
    if (payload.delivery !== undefined) {
      const valid = validateTaskDelivery(payload.delivery);
      if (!valid) throw validationError();
      delivery = valid;
    }
    let enabled = true;
    if (payload.enabled !== undefined) {
      const valid = validateTaskEnabled(payload.enabled);
      if (valid === null) throw validationError();
      enabled = valid;
    }
    const agentId = await this.resolveAgentId(workspaceId, payload.agentId);
    let nextRunAt: Date | null = null;
    if (enabled) {
      nextRunAt = computeNextRunAt(schedule, timezone, new Date());
      // 表达式合法但 8 年内没有可执行时间（如 2 月 30 日）：按参数不合法拒绝
      if (!nextRunAt) throw validationError();
    }

    const created = await this.prisma.scheduledTask.create({
      data: { workspaceId, name, prompt, agentId, schedule, timezone, delivery, enabled, nextRunAt },
      include: { agent: { select: { id: true, slug: true, name: true, emoji: true } } },
    });
    return { task: toTaskView(created, null) };
  }

  async updateTask(workspaceId: string, id: string, body: unknown): Promise<{ task: TaskView }> {
    const existing = await this.prisma.scheduledTask.findFirst({ where: { id, workspaceId } });
    if (!existing) throw notFound();
    const payload = asPayload(body);

    const data: Prisma.ScheduledTaskUncheckedUpdateInput = {};
    let schedule = existing.schedule;
    let timezone = existing.timezone as SupportedTimezone;
    let enabled = existing.enabled;
    let scheduleChanged = false;

    if ('name' in payload) {
      const valid = validateTaskName(payload.name);
      if (!valid) throw validationError();
      data.name = valid;
    }
    if ('prompt' in payload) {
      const valid = validateTaskPrompt(payload.prompt);
      if (!valid) throw validationError();
      data.prompt = valid;
    }
    if ('schedule' in payload) {
      const valid = validateCronSchedule(payload.schedule);
      if (!valid) throw validationError();
      data.schedule = valid;
      schedule = valid;
      scheduleChanged = true;
    }
    if ('timezone' in payload) {
      const valid = validateTimezone(payload.timezone);
      if (!valid) throw validationError();
      data.timezone = valid;
      timezone = valid;
      scheduleChanged = true;
    }
    if ('delivery' in payload) {
      const valid = validateTaskDelivery(payload.delivery);
      if (!valid) throw validationError();
      data.delivery = valid;
    }
    if ('enabled' in payload) {
      const valid = validateTaskEnabled(payload.enabled);
      if (valid === null) throw validationError();
      data.enabled = valid;
      if (valid !== enabled) scheduleChanged = true;
      enabled = valid;
    }
    if ('agentId' in payload) {
      data.agentId = await this.resolveAgentId(workspaceId, payload.agentId);
    }

    if (!enabled) {
      data.nextRunAt = null;
    } else if (scheduleChanged || existing.nextRunAt === null) {
      const nextRunAt = computeNextRunAt(schedule, timezone, new Date());
      if (!nextRunAt) throw validationError();
      data.nextRunAt = nextRunAt;
    }

    const updated = await this.prisma.scheduledTask.update({
      where: { id: existing.id },
      data,
      include: { agent: { select: { id: true, slug: true, name: true, emoji: true } } },
    });
    const lastRun = await this.prisma.scheduledTaskRun.findFirst({
      where: { taskId: updated.id },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    });
    return { task: toTaskView(updated, lastRun) };
  }

  async deleteTask(workspaceId: string, id: string): Promise<void> {
    const deleted = await this.prisma.scheduledTask.deleteMany({ where: { id, workspaceId } });
    if (deleted.count === 0) throw notFound();
  }

  /** 手动触发（D-063）：立即执行一次（不受启用状态限制），同时作为失败后的重试入口。 */
  async runTask(workspaceId: string, id: string): Promise<{ run: TaskRunView; task: TaskView }> {
    const task = await this.prisma.scheduledTask.findFirst({ where: { id, workspaceId } });
    if (!task) throw notFound();
    const run = await this.executeTask(task, 'manual');
    const refreshed = await this.prisma.scheduledTask.findUnique({
      where: { id: task.id },
      include: { agent: { select: { id: true, slug: true, name: true, emoji: true } } },
    });
    if (!refreshed) throw notFound();
    return { run: toRunView(run), task: toTaskView(refreshed, run) };
  }

  async listRuns(
    workspaceId: string,
    taskId: string,
    query: Record<string, unknown>,
  ): Promise<{ runs: TaskRunView[] }> {
    const task = await this.prisma.scheduledTask.findFirst({
      where: { id: taskId, workspaceId },
      select: { id: true },
    });
    if (!task) throw notFound();
    const limit = parseLimitParam(query.limit, TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT);
    if (limit === null) throw validationError();
    const runs = await this.prisma.scheduledTaskRun.findMany({
      where: { taskId: task.id, workspaceId },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return { runs: runs.map(toRunView) };
  }

  /** 调度 tick 入口：补齐缺失的下次执行时间，并执行所有已到期的启用任务（单条失败不影响其他任务）。 */
  async runDueTasks(now: Date = new Date()): Promise<void> {
    const missing = await this.prisma.scheduledTask.findMany({
      where: { enabled: true, nextRunAt: null },
      select: { id: true, schedule: true, timezone: true },
    });
    for (const task of missing) {
      const next = computeNextRunAt(task.schedule, task.timezone as SupportedTimezone, now);
      if (!next) continue;
      await this.prisma.scheduledTask
        .updateMany({ where: { id: task.id, nextRunAt: null }, data: { nextRunAt: next } })
        .catch(() => undefined);
    }

    const due = await this.prisma.scheduledTask.findMany({
      where: { enabled: true, nextRunAt: { lte: now } },
      orderBy: [{ nextRunAt: 'asc' }, { id: 'asc' }],
    });
    for (const task of due) {
      try {
        await this.executeTask(task, 'schedule');
        // 跳过场景（未配置模型 / 租约冲突）不推进 nextRunAt：此处兜底推进，避免每分钟重复触发
        const latest = await this.prisma.scheduledTask.findUnique({
          where: { id: task.id },
          select: { enabled: true, nextRunAt: true, schedule: true, timezone: true },
        });
        if (latest && latest.enabled && latest.nextRunAt && latest.nextRunAt.getTime() <= now.getTime()) {
          const next = computeNextRunAt(latest.schedule, latest.timezone as SupportedTimezone, now);
          await this.prisma.scheduledTask
            .updateMany({ where: { id: task.id, nextRunAt: { lte: now } }, data: { nextRunAt: next } })
            .catch(() => undefined);
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : 'UnknownError';
        console.error(`[api] 定时任务调度异常 ${name}`);
      }
    }
  }

  private async resolveAgentId(workspaceId: string, value: unknown): Promise<string> {
    if (value === undefined) {
      const agent = await this.prisma.agent.findFirst({
        where: { workspaceId, enabled: true, isDefault: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true },
      });
      const fallback =
        agent ??
        (await this.prisma.agent.findFirst({
          where: { workspaceId, enabled: true },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          select: { id: true },
        }));
      if (!fallback) throw internalError();
      return fallback.id;
    }
    if (typeof value !== 'string') throw validationError();
    const trimmed = value.trim();
    if (trimmed.length < 1 || trimmed.length > 100) throw validationError();
    const agent = await this.prisma.agent.findFirst({
      where: { id: trimmed, workspaceId, enabled: true },
      select: { id: true },
    });
    // 不存在、停用或他空间统一按参数不合法处理，不泄露存在性
    if (!agent) throw validationError();
    return agent.id;
  }

  private async recordSkippedRun(
    task: ScheduledTask,
    trigger: TaskRunTriggerValue,
    summary: string,
  ): Promise<ScheduledTaskRun> {
    const now = new Date();
    return this.prisma.scheduledTaskRun.create({
      data: {
        taskId: task.id,
        workspaceId: task.workspaceId,
        status: JobRunStatus.skipped,
        trigger: trigger as JobRunTrigger,
        startedAt: now,
        finishedAt: now,
        summary,
      },
    });
  }

  /** 执行一次任务：隔离会话 + 非流式生成 + 可选收件箱投递；所有失败都记入执行记录并脱敏。 */
  private async executeTask(task: ScheduledTask, trigger: 'schedule' | 'manual'): Promise<ScheduledTaskRun> {
    const now = new Date();
    if (!this.gateway.isConfigured()) {
      return this.recordSkippedRun(task, trigger, '未配置模型，已跳过');
    }

    const leaseUntil = new Date(now.getTime() + LEASE_MS);
    const acquired = await this.prisma.scheduledTask.updateMany({
      where: { id: task.id, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      data: { lockedUntil: leaseUntil },
    });
    if (acquired.count === 0) {
      return this.recordSkippedRun(task, trigger, '任务正在执行，跳过');
    }

    let runId: string | null = null;
    try {
      const run = await this.prisma.scheduledTaskRun.create({
        data: { taskId: task.id, workspaceId: task.workspaceId, status: JobRunStatus.running, trigger: trigger as JobRunTrigger },
      });
      runId = run.id;

      const agent = await this.prisma.agent.findFirst({
        where: { id: task.agentId, workspaceId: task.workspaceId, enabled: true },
      });
      if (!agent) throw new Error('agent unavailable');

      const conversation = await this.prisma.conversation.create({
        data: {
          workspaceId: task.workspaceId,
          agentId: agent.id,
          title: taskTitle(task.name),
          isolated: true,
        },
      });
      const startedAt = new Date();
      await this.prisma.message.create({
        data: {
          conversationId: conversation.id,
          workspaceId: task.workspaceId,
          role: 'user',
          content: task.prompt,
          createdAt: startedAt,
        },
      });

      const [profile, memorySection, skillsSection] = await Promise.all([
        this.prisma.userProfile.findUnique({ where: { workspaceId: task.workspaceId } }),
        this.memory.buildMemoryContext({
          workspaceId: task.workspaceId,
          agentId: agent.id,
          query: task.prompt,
          budgetChars: this.config.contextMemoryBudgetChars,
        }),
        this.skills.buildSkillsContext({
          workspaceId: task.workspaceId,
          agentId: agent.id,
          query: task.prompt,
          budgetChars: this.config.contextSkillsBudgetChars,
        }),
      ]);
      const systemPrompt = buildSystemPrompt({
        agent,
        profile: profile?.content ?? '',
        memory: memorySection,
        skills: skillsSection,
      });

      const raw = await this.gateway.complete({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: task.prompt },
        ],
        maxTokens: TASK_REPLY_MAX_TOKENS,
        temperature: TASK_TEMPERATURE,
      });
      const reply = raw.trim();
      if (!reply) throw new Error('empty reply');

      const assistantAt = new Date();
      await this.prisma.message.create({
        data: {
          conversationId: conversation.id,
          workspaceId: task.workspaceId,
          role: 'assistant',
          content: reply,
          createdAt: assistantAt,
        },
      });
      await this.prisma.conversation.update({
        where: { id: conversation.id },
        data: { updatedAt: assistantAt },
      });

      let inboxItem: InboxItem | null = null;
      if (task.delivery === 'inbox') {
        inboxItem = await this.prisma.inboxItem.create({
          data: {
            workspaceId: task.workspaceId,
            taskId: task.id,
            runId: run.id,
            title: taskTitle(task.name),
            content: reply,
          },
        });
      }

      const summary = inboxItem
        ? `已生成回复（${reply.length} 字），已投递到收件箱`
        : `已生成回复（${reply.length} 字）`;
      const finishedAt = new Date();
      const nextRunAt =
        trigger === 'schedule'
          ? computeNextRunAt(task.schedule, task.timezone as SupportedTimezone, finishedAt)
          : undefined;
      const updatedRun = await this.prisma.scheduledTaskRun.update({
        where: { id: run.id },
        data: {
          status: JobRunStatus.success,
          finishedAt,
          summary,
          conversationId: conversation.id,
          inboxItemId: inboxItem ? inboxItem.id : null,
          details: {
            conversationId: conversation.id,
            inboxItemId: inboxItem ? inboxItem.id : null,
            delivery: task.delivery,
            replyChars: reply.length,
          } as Prisma.InputJsonValue,
        },
      });
      await this.prisma.scheduledTask.update({
        where: { id: task.id },
        data: { lastRunAt: finishedAt, ...(nextRunAt !== undefined ? { nextRunAt } : {}) },
      });
      return updatedRun;
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      console.error(`[api] 定时任务执行失败 ${name}`);
      const message = describeJobError(error);
      const finishedAt = new Date();
      if (runId) {
        const nextRunAt =
          trigger === 'schedule'
            ? computeNextRunAt(task.schedule, task.timezone as SupportedTimezone, finishedAt)
            : undefined;
        const failedRun = await this.prisma.scheduledTaskRun
          .update({ where: { id: runId }, data: { status: JobRunStatus.failed, finishedAt, error: message } })
          .catch(() => null);
        await this.prisma.scheduledTask
          .update({
            where: { id: task.id },
            data: { lastRunAt: finishedAt, ...(nextRunAt !== undefined ? { nextRunAt } : {}) },
          })
          .catch(() => undefined);
        if (failedRun) return failedRun;
      }
      throw error;
    } finally {
      await this.prisma.scheduledTask
        .updateMany({ where: { id: task.id, lockedUntil: leaseUntil }, data: { lockedUntil: null } })
        .catch(() => undefined);
    }
  }
}
