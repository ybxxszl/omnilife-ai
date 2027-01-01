import { Inject, Injectable } from '@nestjs/common';
import { logError, logWarn } from '../observability/logger';
import { InboxItem, JobRunStatus, JobRunTrigger, Prisma, ScheduledTask, ScheduledTaskRun } from '@prisma/client';

import { buildSystemPrompt } from '../agents/agent-context';
import { AppConfig } from '../config';
import { internalError, notFound, validationError } from '../errors';
import { AiGateway } from '../gateway/ai-gateway';
import { MemoryService } from '../memory/memory.service';
import { PrismaService } from '../prisma.service';
import { SkillsService } from '../skills/skills.service';
import { APP_CONFIG } from '../tokens';
import type { ToolDefinition } from '../tools/tool-registry';
import { buildToolsSection } from '../tools/tools-retrieval';
import { ToolsService } from '../tools/tools.service';
import { computeNextRunAt, SupportedTimezone, validateCronSchedule, validateTimezone } from './cron';
import { JOB_LEASE_MS, LEASE_HEARTBEAT_INTERVAL_MS, LeaseKeeper } from './lease';
import { describeJobError } from './memory-autofill';
import {
  parseLimitParam,
  parseTaskMaxRetries,
  parseTaskModel,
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
  model: string | null;
  maxRetries: number;
  retryCount: number;
  retryAt: string | null;
  agentId: string;
  agent: { id: string; slug: string; name: string; emoji: string };
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastRun: TaskRunView | null;
}

const TASK_REPLY_MAX_TOKENS = 1000;
const TASK_TEMPERATURE = 0.3;
/** 失败自动重试延迟（分钟）：按已重试次数取 5 / 10 / 15 分钟（D-067）。 */
const RETRY_DELAY_MINUTES = [5, 10, 15];

/**
 * 定时任务执行租约心跳（D-073）：执行期间按间隔以当前租约值条件续期，租约丢失或续期失败只记结构化告警。
 */
export function createScheduledTaskLeaseKeeper(
  prisma: PrismaService,
  taskId: string,
  initialUntil: Date,
  options: { leaseMs?: number; intervalMs?: number } = {},
): LeaseKeeper {
  const leaseMs = options.leaseMs ?? JOB_LEASE_MS;
  return new LeaseKeeper({
    initialUntil,
    leaseMs,
    intervalMs: options.intervalMs ?? LEASE_HEARTBEAT_INTERVAL_MS,
    renew: async (currentUntil) => {
      const next = new Date(Date.now() + leaseMs);
      const updated = await prisma.scheduledTask.updateMany({
        where: { id: taskId, lockedUntil: currentUntil },
        data: { lockedUntil: next },
      });
      return updated.count === 1 ? next : null;
    },
    onLost: () => {
      logWarn('jobs.lease_lost', { message: '定时任务租约已丢失', scope: 'scheduled_task' });
    },
    onError: (error) => {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logWarn('jobs.lease_renew_failed', {
        message: `定时任务租约续期失败 ${name}`,
        errorName: name,
        scope: 'scheduled_task',
      });
    },
  });
}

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
    model: task.model,
    maxRetries: task.maxRetries,
    retryCount: task.retryCount,
    retryAt: task.retryAt ? task.retryAt.toISOString() : null,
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
 * - 非流式生成，系统上下文复用助手人格 + 用户画像 + 记忆检索 + 技能注入；
 * - 工具调用（D-067）：TOOLS_ENABLED=true 时仅提供助手策略允许的内置只读工具（写入与 MCP 外部工具不提供、不确认）；
 * - 任务级模型覆盖（D-067）：model 仅覆盖主模型名；失败自动重试（D-067）：定时触发失败按 5/10/15 分钟重试；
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
    private readonly tools: ToolsService,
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
    let model: string | null = null;
    if (payload.model !== undefined) {
      const parsed = parseTaskModel(payload.model);
      if (!parsed.ok) throw validationError();
      model = parsed.value;
    }
    let maxRetries = 0;
    if (payload.maxRetries !== undefined) {
      const parsed = parseTaskMaxRetries(payload.maxRetries);
      if (parsed === null || parsed === undefined) throw validationError();
      maxRetries = parsed;
    }
    const agentId = await this.resolveAgentId(workspaceId, payload.agentId);
    let nextRunAt: Date | null = null;
    if (enabled) {
      nextRunAt = computeNextRunAt(schedule, timezone, new Date());
      // 表达式合法但 8 年内没有可执行时间（如 2 月 30 日）：按参数不合法拒绝
      if (!nextRunAt) throw validationError();
    }

    const created = await this.prisma.scheduledTask.create({
      data: { workspaceId, name, prompt, agentId, schedule, timezone, delivery, enabled, model, maxRetries, nextRunAt },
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
    if ('model' in payload) {
      const parsed = parseTaskModel(payload.model);
      if (!parsed.ok) throw validationError();
      data.model = parsed.value;
    }
    if ('maxRetries' in payload) {
      const parsed = parseTaskMaxRetries(payload.maxRetries);
      if (parsed === null || parsed === undefined) throw validationError();
      data.maxRetries = parsed;
    }
    if ('agentId' in payload) {
      data.agentId = await this.resolveAgentId(workspaceId, payload.agentId);
    }

    // 调度/时区/启用状态变化时重置重试状态（D-067）
    if (scheduleChanged) {
      data.retryAt = null;
      data.retryCount = 0;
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
    if (!run) throw internalError();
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
      where: {
        enabled: true,
        OR: [{ nextRunAt: { lte: now } }, { retryAt: { lte: now } }],
      },
      orderBy: [{ nextRunAt: 'asc' }, { id: 'asc' }],
    });
    for (const task of due) {
      try {
        const run = await this.executeTask(task, 'schedule');
        // 租约被占用（其他实例或手动执行中）：静默跳过，不记跳过记录、不推进 nextRunAt / retryAt，
        // 由持锁实例完成后推进；持锁实例崩溃则租约过期后下一 tick 重入补跑（D-073）
        if (!run) continue;
        // 跳过场景（未配置模型）不推进 nextRunAt：此处兜底推进，避免每分钟重复触发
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
        logError('jobs.task_schedule_failed', { message: `定时任务调度异常 ${name}`, errorName: name });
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

  /**
   * 执行一次任务：隔离会话 + 非流式生成 + 可选收件箱投递；所有失败都记入执行记录并脱敏。
   * 定时触发遇到租约被占用时返回 null（静默跳过，D-073）；手动触发仍记 skipped 执行记录并返回。
   */
  private async executeTask(task: ScheduledTask, trigger: 'schedule' | 'manual'): Promise<ScheduledTaskRun | null> {
    const now = new Date();
    if (!this.gateway.isConfigured()) {
      await this.prisma.scheduledTask
        .updateMany({ where: { id: task.id }, data: { retryAt: null, retryCount: 0 } })
        .catch(() => undefined);
      return this.recordSkippedRun(task, trigger, '未配置模型，已跳过');
    }

    const leaseUntil = new Date(now.getTime() + JOB_LEASE_MS);
    const acquired = await this.prisma.scheduledTask.updateMany({
      where: { id: task.id, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      data: { lockedUntil: leaseUntil, retryAt: null },
    });
    if (acquired.count === 0) {
      if (trigger === 'schedule') return null;
      return this.recordSkippedRun(task, trigger, '任务正在执行，跳过');
    }

    const keeper = createScheduledTaskLeaseKeeper(this.prisma, task.id, leaseUntil);
    keeper.start();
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

      // 无人值守工具边界（D-067）：只提供助手策略允许的内置只读工具；写入与 MCP 外部工具不提供、不创建确认
      let availableTools: ToolDefinition[] = [];
      if (this.config.toolsEnabled) {
        const resolved = await this.tools.resolveAvailableTools(task.workspaceId, agent.id);
        availableTools = resolved.filter((tool) => tool.kind === 'read');
      }
      const useTools = availableTools.length > 0;
      const skillsDirectoryOnly = useTools && availableTools.some((tool) => tool.name === 'read_skill');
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
          directoryOnly: skillsDirectoryOnly,
        }),
      ]);
      const systemPrompt = buildSystemPrompt({
        agent,
        profile: profile?.content ?? '',
        memory: memorySection,
        skills: skillsSection,
        tools: useTools ? buildToolsSection(availableTools) : '',
      });

      const messages = [
        { role: 'system' as const, content: systemPrompt },
        { role: 'user' as const, content: task.prompt },
      ];
      let reply = '';
      let toolCalls: Array<{ id: string; name: string; ok: boolean; summary: string }> = [];
      if (useTools) {
        const executeTool = this.tools.createExecutor({
          workspaceId: task.workspaceId,
          agentId: agent.id,
          allowedTools: availableTools.map((tool) => tool.name),
        });
        const result = await this.gateway.completeWithTools({
          messages,
          tools: availableTools.map((tool) => ({
            type: 'function' as const,
            function: { name: tool.name, description: tool.description, parameters: tool.parameters },
          })),
          executeTool,
          model: task.model ?? undefined,
        });
        reply = result.text.trim();
        toolCalls = result.toolCalls;
      } else {
        const raw = await this.gateway.complete({
          messages,
          maxTokens: TASK_REPLY_MAX_TOKENS,
          temperature: TASK_TEMPERATURE,
          model: task.model ?? undefined,
        });
        reply = raw.trim();
      }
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
            model: task.model ?? null,
            toolCalls: toolCalls.map((call) => ({
              name: call.name,
              ok: call.ok,
              summary: call.summary,
            })),
          } as Prisma.InputJsonValue,
        },
      });
      await this.prisma.scheduledTask.update({
        where: { id: task.id },
        data: { lastRunAt: finishedAt, retryCount: 0, retryAt: null, ...(nextRunAt !== undefined ? { nextRunAt } : {}) },
      });
      return updatedRun;
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('jobs.task_execute_failed', { message: `定时任务执行失败 ${name}`, errorName: name });
      const message = describeJobError(error);
      const finishedAt = new Date();
      if (runId) {
        const nextRunAt =
          trigger === 'schedule'
            ? computeNextRunAt(task.schedule, task.timezone as SupportedTimezone, finishedAt)
            : undefined;
        // 定时触发失败自动重试（D-067）：剩余次数 > 0 时按 5/10/15 分钟延迟重试；用尽或手动触发不安排重试
        const canRetry = trigger === 'schedule' && task.retryCount < task.maxRetries;
        const retryDelayMinutes = RETRY_DELAY_MINUTES[Math.min(task.retryCount, RETRY_DELAY_MINUTES.length - 1)];
        const retryAt = canRetry ? new Date(finishedAt.getTime() + retryDelayMinutes * 60 * 1000) : null;
        const failedRun = await this.prisma.scheduledTaskRun
          .update({
            where: { id: runId },
            data: {
              status: JobRunStatus.failed,
              finishedAt,
              error: message,
              details: {
                attempt: task.retryCount + 1,
                retryAt: retryAt ? retryAt.toISOString() : null,
              } as Prisma.InputJsonValue,
            },
          })
          .catch(() => null);
        const retryData =
          trigger === 'schedule'
            ? canRetry
              ? { retryAt, retryCount: task.retryCount + 1 }
              : { retryAt: null, retryCount: 0 }
            : {};
        await this.prisma.scheduledTask
          .update({
            where: { id: task.id },
            data: { lastRunAt: finishedAt, ...(nextRunAt !== undefined ? { nextRunAt } : {}), ...retryData },
          })
          .catch(() => undefined);
        if (failedRun) return failedRun;
      }
      throw error;
    } finally {
      await keeper.stop();
      await this.prisma.scheduledTask
        .updateMany({ where: { id: task.id, lockedUntil: keeper.until }, data: { lockedUntil: null } })
        .catch(() => undefined);
    }
  }
}
