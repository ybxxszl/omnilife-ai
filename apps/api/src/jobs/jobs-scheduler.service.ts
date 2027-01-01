import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';

import { AppConfig } from '../config';
import { logError } from '../observability/logger';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';
import { JobsService } from './jobs.service';
import { isAutofillHourReached, shanghaiYesterdayDateString } from './memory-autofill';
import { ScheduledTasksService } from './scheduled-tasks.service';

export const SCHEDULER_TICK_INTERVAL_MS = 60_000;

/**
 * 进程内定时调度器（D-054 / D-063）：负责每日自动填充与用户自定义定时任务。
 * 由 main 在应用监听后调用 start()（集成测试不启动定时器，可直接调用 tick() 验证）；
 * 每分钟检查一次：已到配置小时且游标落后于昨天时触发每日自动填充；已到 nextRunAt 的启用定时任务逐条执行。
 * 单条失败由执行记录留痕，不崩溃进程。
 */
@Injectable()
export class JobsSchedulerService implements OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly tasks: ScheduledTasksService,
  ) {}

  start(): void {
    // 始终启动定时器（D-063）：即使自动填充关闭，也要处理用户自定义定时任务
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runScheduledTick();
    }, SCHEDULER_TICK_INTERVAL_MS);
    this.timer.unref?.();
    void this.runScheduledTick();
  }

  /**
   * 定时器回调入口（D-073）：上一轮 tick 尚未结束时跳过本轮，避免同一进程内调度重叠；
   * 直接调用 tick() 的测试语义不变。
   */
  async runScheduledTick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.tick();
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('jobs.scheduler_failed', { message: `定时任务调度异常 ${name}`, errorName: name });
    } finally {
      this.ticking = false;
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  onModuleDestroy(): void {
    this.stop();
  }

  /** 单次调度检查：每日自动填充（到点、未处理过昨天且模型可用）与到期用户定时任务。 */
  async tick(now: Date = new Date()): Promise<void> {
    if (this.jobs.isAutofillEnabled() && isAutofillHourReached(now, this.config.memoryAutofillHour)) {
      const targetDate = shanghaiYesterdayDateString(now);
      const jobs = await this.prisma.job.findMany({
        where: { type: 'daily_autofill', enabled: true },
        select: { workspaceId: true, cursor: true },
      });
      for (const job of jobs) {
        if (job.cursor && job.cursor >= targetDate) continue;
        try {
          await this.jobs.runDailyAutofill(job.workspaceId, { targetDate, trigger: 'schedule', now });
        } catch (error) {
          const name = error instanceof Error ? error.name : 'UnknownError';
          logError('jobs.scheduler_task_failed', { message: `定时任务执行异常 ${name}`, errorName: name });
        }
      }
    }
    try {
      await this.tasks.runDueTasks(now);
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('jobs.scheduler_failed', { message: `定时任务调度异常 ${name}`, errorName: name });
    }
  }
}
