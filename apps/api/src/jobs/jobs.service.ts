import { Inject, Injectable } from '@nestjs/common';
import { logError, logWarn } from '../observability/logger';
import { Job, JobRun, JobRunStatus, JobRunTrigger, JobType, Prisma } from '@prisma/client';

import { AppConfig } from '../config';
import { validationError } from '../errors';
import { AiGateway } from '../gateway/ai-gateway';
import { MemoryService } from '../memory/memory.service';
import { validateDailyNoteDate } from '../memory/memory-input';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';
import { JOB_LEASE_MS, LEASE_HEARTBEAT_INTERVAL_MS, LeaseKeeper } from './lease';
import {
  AUTO_SHARED_DOC_SOURCE_KEY,
  AUTO_SHARED_DOC_TITLE,
  dailyAutofillSchedule,
  JOB_DEFINITIONS,
  JobTypeValue,
  JOB_TIMEZONE,
  validateJobType,
} from './job-definitions';
import {
  appendSharedFactsBlock,
  buildAutofillMessages,
  buildExtractionMessages,
  buildExtractionNoteContent,
  describeJobError,
  filterNewFacts,
  filterNewPages,
  fitFactsToContentLimit,
  formatAutofillSummary,
  parseAutofillResult,
  parseExtractionResult,
  shanghaiDayRangeUtc,
  shanghaiYesterdayDateString,
} from './memory-autofill';

export type JobRunStatusValue = 'running' | 'success' | 'failed' | 'skipped';
export type JobRunTriggerValue = 'event' | 'schedule' | 'manual';

export interface ExtractionInput {
  workspaceId: string;
  agentId: string;
  conversationId: string;
  assistantMessageId: string;
  userContent: string;
  assistantContent: string;
}

export interface ExtractionOutcome {
  status: 'success' | 'failed' | 'skipped';
  entriesCreated: number;
  duplicatesSkipped: number;
  noteAppended: boolean;
  error?: string;
}

export interface AutofillOutcome {
  status: 'success' | 'failed' | 'skipped';
  date: string | null;
  factsWritten: number;
  factsSkipped: number;
  pagesWritten: number;
  pagesSkipped: number;
  summary: string;
  error?: string;
}

export interface JobRunView {
  id: string;
  type: JobTypeValue;
  status: JobRunStatusValue;
  trigger: JobRunTriggerValue;
  startedAt: string;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  details: unknown;
}

export interface JobView {
  id: string;
  type: JobTypeValue;
  name: string;
  enabled: boolean;
  schedule: string | null;
  timezone: string;
  cursor: string | null;
  lastRunAt: string | null;
  lastRun: Omit<JobRunView, 'type'> | null;
}

const RUNS_DEFAULT_LIMIT = 20;
const RUNS_MAX_LIMIT = 100;
const AUTOFILL_ENTRY_SCAN_LIMIT = 200;

/**
 * 每日自动填充租约心跳（D-073）：执行期间按间隔以当前租约值条件续期，租约丢失或续期失败只记结构化告警。
 */
export function createJobLeaseKeeper(
  prisma: PrismaService,
  jobId: string,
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
      const updated = await prisma.job.updateMany({
        where: { id: jobId, lockedUntil: currentUntil },
        data: { lockedUntil: next },
      });
      return updated.count === 1 ? next : null;
    },
    onLost: () => {
      logWarn('jobs.lease_lost', { message: '后台任务租约已丢失', scope: 'daily_autofill' });
    },
    onError: (error) => {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logWarn('jobs.lease_renew_failed', {
        message: `后台任务租约续期失败 ${name}`,
        errorName: name,
        scope: 'daily_autofill',
      });
    },
  });
}

function toRunView(run: JobRun, type: JobTypeValue): JobRunView {
  return {
    id: run.id,
    type,
    status: run.status,
    trigger: run.trigger,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    summary: run.summary,
    error: run.error,
    details: run.details ?? null,
  };
}

function toLastRunView(run: JobRun): Omit<JobRunView, 'type'> {
  return {
    id: run.id,
    status: run.status,
    trigger: run.trigger,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    summary: run.summary,
    error: run.error,
    details: run.details ?? null,
  };
}

function normalizeKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class JobsService {
  /** 对话记忆提炼按空间串行排队（进程内）：避免同一助手的连续消息并发写入导致重复条目。 */
  private readonly extractionChains = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: AiGateway,
    private readonly memory: MemoryService,
  ) {}

  /** 定时自动填充是否具备运行条件：开关打开且已配置模型。 */
  isAutofillEnabled(): boolean {
    return this.config.memoryAutofillEnabled && this.gateway.isConfigured();
  }

  /**
   * 对话完整回复落库后触发记忆提炼（D-054）：不阻塞调用方；未开启或未配置模型直接跳过；
   * 同一空间的提炼任务串行执行，异常只记录日志不向调用方抛出。
   */
  scheduleExtraction(input: ExtractionInput): void {
    if (!this.config.memoryAutoExtractEnabled || !this.gateway.isConfigured()) return;
    const previous = this.extractionChains.get(input.workspaceId) ?? Promise.resolve();
    const next = previous
      .then(() => this.runExtraction(input, 'event'))
      .then(() => undefined)
      .catch((error: unknown) => {
        const name = error instanceof Error ? error.name : 'UnknownError';
        logError('jobs.extract_schedule_failed', { message: `记忆提炼任务调度异常 ${name}`, errorName: name });
      })
      .finally(() => {
        if (this.extractionChains.get(input.workspaceId) === next) {
          this.extractionChains.delete(input.workspaceId);
        }
      });
    this.extractionChains.set(input.workspaceId, next);
  }

  /** 执行一次对话记忆提炼（事件驱动或直接调用）：写入私有条目与当日日记，失败记 JobRun 并脱敏。 */
  async runExtraction(input: ExtractionInput, trigger: JobRunTriggerValue = 'event'): Promise<ExtractionOutcome> {
    const job = await this.ensureJob(input.workspaceId, 'memory_extract');
    if (!this.gateway.isConfigured()) {
      await this.recordSkippedRun(job, trigger, '未配置模型，已跳过');
      return { status: 'skipped', entriesCreated: 0, duplicatesSkipped: 0, noteAppended: false };
    }

    let runId: string | null = null;
    try {
      const run = await this.prisma.jobRun.create({
        data: { jobId: job.id, workspaceId: input.workspaceId, status: 'running', trigger },
      });
      runId = run.id;

      const agent = await this.prisma.agent.findFirst({
        where: { id: input.agentId, workspaceId: input.workspaceId },
        select: { name: true },
      });
      if (!agent) throw new Error('agent not found');

      const raw = await this.gateway.complete({
        messages: buildExtractionMessages({
          agentName: agent.name,
          userContent: input.userContent,
          assistantContent: input.assistantContent,
        }),
        maxTokens: 600,
        temperature: 0.2,
      });
      const parsed = parseExtractionResult(raw);

      // 与当前助手已有的私有 active 条目去重（归一化文本比较）
      const existing = await this.prisma.memoryEntry.findMany({
        where: {
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          privacyTier: 'private',
          status: 'active',
        },
        select: { content: true },
      });
      const existingKeys = new Set(existing.map((row) => normalizeKey(row.content)));
      const fresh = parsed.entries.filter((entry) => !existingKeys.has(normalizeKey(entry.content)));
      const duplicatesSkipped = parsed.entries.length - fresh.length;

      let entriesCreated = 0;
      if (fresh.length > 0) {
        const created = await this.prisma.memoryEntry.createMany({
          data: fresh.map((entry) => ({
            workspaceId: input.workspaceId,
            agentId: input.agentId,
            kind: entry.kind,
            content: entry.content,
            tags: entry.tags,
            privacyTier: 'private',
            source: 'conversation',
            sourceRef: input.assistantMessageId,
            confidence: entry.confidence,
          })),
        });
        entriesCreated = created.count;
      }

      let noteAppended = false;
      const noteContent = buildExtractionNoteContent(parsed.summary, fresh);
      if (noteContent) {
        await this.memory.appendDailyNote(input.workspaceId, { agentId: input.agentId, content: noteContent });
        noteAppended = true;
      }

      const summaryParts: string[] = [];
      if (entriesCreated > 0) summaryParts.push(`新增 ${entriesCreated} 条记忆`);
      if (noteAppended) summaryParts.push('追加日记');
      let summary = summaryParts.length > 0 ? summaryParts.join('并') : '无新的长期记忆';
      if (duplicatesSkipped > 0) summary += `（跳过 ${duplicatesSkipped} 条重复）`;

      const finishedAt = new Date();
      await this.prisma.jobRun.update({
        where: { id: runId },
        data: {
          status: 'success',
          finishedAt,
          summary,
          details: { entriesCreated, duplicatesSkipped, noteAppended } as Prisma.InputJsonValue,
        },
      });
      await this.prisma.job.update({ where: { id: job.id }, data: { lastRunAt: finishedAt } });
      return { status: 'success', entriesCreated, duplicatesSkipped, noteAppended };
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('jobs.extract_failed', { message: `记忆提炼任务失败 ${name}`, errorName: name });
      const message = describeJobError(error);
      const finishedAt = new Date();
      if (runId) {
        await this.prisma.jobRun
          .update({ where: { id: runId }, data: { status: 'failed', finishedAt, error: message } })
          .catch(() => undefined);
      }
      await this.prisma.job.update({ where: { id: job.id }, data: { lastRunAt: finishedAt } }).catch(() => undefined);
      return { status: 'failed', entriesCreated: 0, duplicatesSkipped: 0, noteAppended: false, error: message };
    }
  }

  /**
   * 执行一次每日自动填充（D-054、D-070）：扫描目标日期（默认昨天）各启用助手的日记与当日变化条目，
   * 经网关提炼跨助手共享事实与知识库页面，追加到共享记忆文档并写入知识库（不覆盖人工页面）；
   * 成功推进游标，失败保留游标。
   */
  async runDailyAutofill(
    workspaceId: string,
    options: { targetDate?: string; trigger?: JobRunTriggerValue; now?: Date } = {},
  ): Promise<AutofillOutcome> {
    const now = options.now ?? new Date();
    const trigger = options.trigger ?? 'manual';
    const targetDate = options.targetDate ?? shanghaiYesterdayDateString(now);
    if (!validateDailyNoteDate(targetDate)) {
      throw new Error('自动填充目标日期非法');
    }
    const job = await this.ensureJob(workspaceId, 'daily_autofill');

    if (!this.gateway.isConfigured()) {
      await this.recordSkippedRun(job, trigger, '未配置模型，已跳过');
      return {
        status: 'skipped',
        date: targetDate,
        factsWritten: 0,
        factsSkipped: 0,
        pagesWritten: 0,
        pagesSkipped: 0,
        summary: '未配置模型，已跳过',
      };
    }
    if (job.cursor && job.cursor >= targetDate) {
      const summary = `已处理 ${targetDate}，跳过`;
      await this.recordSkippedRun(job, trigger, summary);
      return {
        status: 'skipped',
        date: targetDate,
        factsWritten: 0,
        factsSkipped: 0,
        pagesWritten: 0,
        pagesSkipped: 0,
        summary,
      };
    }

    const leaseUntil = new Date(now.getTime() + JOB_LEASE_MS);
    const acquired = await this.prisma.job.updateMany({
      where: { id: job.id, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      data: { lockedUntil: leaseUntil },
    });
    if (acquired.count === 0) {
      const summary = '任务正在执行，跳过';
      return {
        status: 'skipped',
        date: targetDate,
        factsWritten: 0,
        factsSkipped: 0,
        pagesWritten: 0,
        pagesSkipped: 0,
        summary,
      };
    }

    const keeper = createJobLeaseKeeper(this.prisma, job.id, leaseUntil);
    keeper.start();
    let runId: string | null = null;
    try {
      const run = await this.prisma.jobRun.create({
        data: { jobId: job.id, workspaceId, status: 'running', trigger },
      });
      runId = run.id;

      const agents = await this.prisma.agent.findMany({
        where: { workspaceId, enabled: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, name: true },
      });
      const agentNames = new Map(agents.map((agent) => [agent.id, agent.name]));
      const agentIds = agents.map((agent) => agent.id);
      const range = shanghaiDayRangeUtc(targetDate);

      const [noteRows, entryRows] = await Promise.all([
        agentIds.length === 0
          ? Promise.resolve([])
          : this.prisma.dailyNote.findMany({
              where: { workspaceId, date: targetDate, agentId: { in: agentIds }, content: { not: '' } },
              orderBy: [{ updatedAt: 'asc' }],
            }),
        agentIds.length === 0
          ? Promise.resolve([])
          : this.prisma.memoryEntry.findMany({
              where: {
                workspaceId,
                agentId: { in: agentIds },
                privacyTier: 'private',
                status: 'active',
                updatedAt: { gte: range.start, lt: range.end },
              },
              orderBy: [{ updatedAt: 'desc' }],
              take: AUTOFILL_ENTRY_SCAN_LIMIT,
            }),
      ]);

      const notes = noteRows
        .map((row) => ({ agentName: agentNames.get(row.agentId) ?? '', content: row.content }))
        .filter((item) => item.agentName.length > 0);
      const entries = entryRows
        .map((row) => ({
          agentName: row.agentId ? agentNames.get(row.agentId) ?? '' : '',
          content: row.content,
          tags: row.tags,
        }))
        .filter((item) => item.agentName.length > 0);

      if (notes.length === 0 && entries.length === 0) {
        const finishedAt = new Date();
        await this.finishRun(runId, 'success', finishedAt, '无新内容', {
          date: targetDate,
          factsWritten: 0,
          factsSkipped: 0,
          factsCandidate: 0,
          pagesWritten: 0,
          pagesSkipped: 0,
          pagesCandidate: 0,
        });
        await this.advanceCursor(job.id, targetDate, finishedAt);
        return {
          status: 'success',
          date: targetDate,
          factsWritten: 0,
          factsSkipped: 0,
          pagesWritten: 0,
          pagesSkipped: 0,
          summary: '无新内容',
        };
      }

      const raw = await this.gateway.complete({
        messages: buildAutofillMessages({ date: targetDate, notes, entries }),
        maxTokens: 1600,
        temperature: 0.2,
      });
      const parsed = parseAutofillResult(raw);

      const [existingDoc, existingPages] = await Promise.all([
        this.prisma.memoryDocument.findUnique({
          where: { workspaceId_sourceKey: { workspaceId, sourceKey: AUTO_SHARED_DOC_SOURCE_KEY } },
        }),
        this.prisma.knowledgePage.findMany({
          where: { workspaceId },
          select: { title: true, sourceKey: true },
        }),
      ]);
      const existingContent = existingDoc?.content ?? '';
      const newFacts = filterNewFacts(existingContent, parsed.facts);
      const fitting = fitFactsToContentLimit(existingContent, targetDate, newFacts);
      const factsSkipped = parsed.facts.length - newFacts.length + (newFacts.length - fitting.length);
      const acceptedPages = filterNewPages(existingPages, targetDate, parsed.pages);
      let pagesWritten = 0;

      if (fitting.length > 0 || acceptedPages.length > 0) {
        const content = appendSharedFactsBlock(existingContent, targetDate, fitting);
        await this.prisma.$transaction(async (tx) => {
          if (fitting.length > 0) {
            if (existingDoc) {
              await tx.memoryDocument.update({ where: { id: existingDoc.id }, data: { content } });
            } else {
              await tx.memoryDocument.create({
                data: {
                  workspaceId,
                  agentId: null,
                  kind: 'shared',
                  title: AUTO_SHARED_DOC_TITLE,
                  content,
                  sourceKey: AUTO_SHARED_DOC_SOURCE_KEY,
                },
              });
            }
          }
          if (acceptedPages.length > 0) {
            const created = await tx.knowledgePage.createMany({
              data: acceptedPages.map(({ page, sourceKey }) => ({
                workspaceId,
                pageType: page.pageType,
                title: page.title,
                tags: page.tags,
                status: 'active',
                body: page.body,
                sourceIds: [],
                sourceKey,
              })),
              skipDuplicates: true,
            });
            pagesWritten = created.count;
          }
        });
      }
      const pagesSkipped = parsed.pages.length - pagesWritten;
      const summary = formatAutofillSummary({
        factsWritten: fitting.length,
        pagesWritten,
        factsCandidate: parsed.facts.length,
        pagesCandidate: parsed.pages.length,
        factsNew: newFacts.length,
        pagesNew: acceptedPages.length,
      });

      const finishedAt = new Date();
      await this.finishRun(runId, 'success', finishedAt, summary, {
        date: targetDate,
        factsWritten: fitting.length,
        factsSkipped,
        factsCandidate: parsed.facts.length,
        pagesWritten,
        pagesSkipped,
        pagesCandidate: parsed.pages.length,
      });
      await this.advanceCursor(job.id, targetDate, finishedAt);
      return {
        status: 'success',
        date: targetDate,
        factsWritten: fitting.length,
        factsSkipped,
        pagesWritten,
        pagesSkipped,
        summary,
      };
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('jobs.autofill_failed', { message: `每日自动填充任务失败 ${name}`, errorName: name });
      const message = describeJobError(error);
      const finishedAt = new Date();
      if (runId) {
        await this.prisma.jobRun
          .update({ where: { id: runId }, data: { status: 'failed', finishedAt, error: message } })
          .catch(() => undefined);
      }
      await this.prisma.job.update({ where: { id: job.id }, data: { lastRunAt: finishedAt } }).catch(() => undefined);
      return {
        status: 'failed',
        date: targetDate,
        factsWritten: 0,
        factsSkipped: 0,
        pagesWritten: 0,
        pagesSkipped: 0,
        summary: '任务失败',
        error: message,
      };
    } finally {
      await keeper.stop();
      await this.prisma.job
        .updateMany({ where: { id: job.id, lockedUntil: keeper.until }, data: { lockedUntil: null } })
        .catch(() => undefined);
    }
  }

  /** 内置任务手动触发（D-063）：仅每日自动填充允许；记忆提炼为事件驱动，不接受手动触发。 */
  async runBuiltInJob(workspaceId: string, type: string): Promise<{ outcome: AutofillOutcome }> {
    if (type !== 'daily_autofill') throw validationError();
    const outcome = await this.runDailyAutofill(workspaceId, { trigger: 'manual' });
    return { outcome };
  }

  /** 任务列表与最近一次执行（只读 API，D-054）。 */
  async listJobs(workspaceId: string): Promise<{ jobs: JobView[] }> {
    const jobs = await this.prisma.job.findMany({
      where: { workspaceId },
      orderBy: [{ type: 'asc' }],
    });
    const views: JobView[] = [];
    for (const job of jobs) {
      const lastRun = await this.prisma.jobRun.findFirst({
        where: { jobId: job.id },
        orderBy: [{ startedAt: 'desc' }],
      });
      views.push({
        id: job.id,
        type: job.type,
        name: job.name,
        enabled: job.enabled,
        schedule: job.schedule,
        timezone: job.timezone,
        cursor: job.cursor,
        lastRunAt: job.lastRunAt ? job.lastRunAt.toISOString() : null,
        lastRun: lastRun ? toLastRunView(lastRun) : null,
      });
    }
    return { jobs: views };
  }

  /** 执行记录列表（只读 API，D-054）：type 可选、limit 1–100 默认 20；按开始时间倒序。 */
  async listRuns(workspaceId: string, query: Record<string, unknown>): Promise<{ runs: JobRunView[] }> {
    let type: JobTypeValue | undefined;
    if (query.type !== undefined) {
      const valid = validateJobType(query.type);
      if (!valid) throw validationError();
      type = valid;
    }
    let limit = RUNS_DEFAULT_LIMIT;
    if (query.limit !== undefined) {
      const raw = query.limit;
      const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > RUNS_MAX_LIMIT) throw validationError();
      limit = parsed;
    }
    const rows = await this.prisma.jobRun.findMany({
      where: { workspaceId, ...(type ? { job: { type } } : {}) },
      include: { job: { select: { type: true } } },
      orderBy: [{ startedAt: 'desc' }],
      take: limit,
    });
    return { runs: rows.map((row) => toRunView(row, row.job.type)) };
  }

  private async ensureJob(workspaceId: string, type: JobTypeValue): Promise<Job> {
    const existing = await this.prisma.job.findUnique({ where: { workspaceId_type: { workspaceId, type } } });
    if (existing) return existing;
    const definition = JOB_DEFINITIONS.find((item) => item.type === type);
    const schedule = type === 'daily_autofill' ? dailyAutofillSchedule(this.config.memoryAutofillHour) : null;
    try {
      return await this.prisma.job.create({
        data: {
          workspaceId,
          type: type as JobType,
          name: definition?.name ?? type,
          schedule,
          timezone: JOB_TIMEZONE,
        },
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const created = await this.prisma.job.findUnique({ where: { workspaceId_type: { workspaceId, type } } });
      if (!created) throw error;
      return created;
    }
  }

  private async recordSkippedRun(job: Job, trigger: JobRunTriggerValue, summary: string): Promise<void> {
    const now = new Date();
    await this.prisma.jobRun.create({
      data: {
        jobId: job.id,
        workspaceId: job.workspaceId,
        status: JobRunStatus.skipped,
        trigger: trigger as JobRunTrigger,
        startedAt: now,
        finishedAt: now,
        summary,
      },
    });
  }

  private async finishRun(
    runId: string,
    status: 'success' | 'failed',
    finishedAt: Date,
    summary: string,
    details?: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.jobRun.update({
      where: { id: runId },
      data: {
        status,
        finishedAt,
        summary,
        ...(details ? { details: details as Prisma.InputJsonValue } : {}),
      },
    });
  }

  private async advanceCursor(jobId: string, targetDate: string, finishedAt: Date): Promise<void> {
    await this.prisma.job.update({
      where: { id: jobId },
      data: { cursor: targetDate, lastRunAt: finishedAt },
    });
  }
}
