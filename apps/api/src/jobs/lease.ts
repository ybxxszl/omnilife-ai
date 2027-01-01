export const JOB_LEASE_MS = 5 * 60 * 1000;
export const LEASE_HEARTBEAT_INTERVAL_MS = 100 * 1000;

export interface LeaseKeeperOptions {
  initialUntil: Date;
  leaseMs: number;
  intervalMs: number;
  /** 以当前租约值条件续期：成功返回新的租约截止时间，租约已不属于本执行者返回 null。 */
  renew: (currentUntil: Date) => Promise<Date | null>;
  onLost?: () => void;
  onError?: (error: unknown) => void;
}

/**
 * 执行租约心跳（D-073）：长耗时任务执行期间按固定间隔续期，避免租约过期后被其他实例重入；
 * 续期始终以「当前租约值」做条件更新，租约已被释放或被其他实例接管时停止续期并回调 onLost；
 * stop() 停止定时器并等待在途续期，调用方随后按 `until` 条件释放租约，避免误删其他实例的租约。
 */
export class LeaseKeeper {
  private currentUntil: Date;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly options: LeaseKeeperOptions) {
    this.currentUntil = options.initialUntil;
  }

  get until(): Date {
    return this.currentUntil;
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => {
      this.renewOnce();
    }, this.options.intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimer();
    if (this.inFlight) await this.inFlight;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private renewOnce(): void {
    if (this.stopped || this.inFlight) return;
    const currentUntil = this.currentUntil;
    const run = (async () => {
      try {
        const next = await this.options.renew(currentUntil);
        if (next) {
          // 续期成功后数据库租约值已变为 next：即使期间已请求 stop，也必须同步本地值供调用方按值释放
          this.currentUntil = next;
        } else {
          this.clearTimer();
          if (!this.stopped) {
            this.stopped = true;
            this.options.onLost?.();
          }
        }
      } catch (error) {
        if (!this.stopped) this.options.onError?.(error);
      } finally {
        this.inFlight = null;
      }
    })();
    this.inFlight = run;
  }
}
