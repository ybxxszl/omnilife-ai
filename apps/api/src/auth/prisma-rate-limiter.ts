import { PrismaService } from '../prisma.service';
import {
  LoginRateLimiter,
  RateLimitDecision,
  ThrottleEntry,
  recordFailure,
  recordRelease,
  reserveAttempt,
} from './rate-limiter';

interface ThrottleRow {
  windowStart: Date;
  failures: number;
  inFlight: number;
}

/**
 * 数据库级登录节流（D-039）：状态存 LoginThrottle 表（每个来源 IP 一行）。
 * 每次操作在事务内对目标行 `SELECT ... FOR UPDATE`，并发请求串行化，多实例共享数据库时计数互通；
 * 判定逻辑复用 rate-limiter.ts 的纯函数，语义与 D-015/D-019 一致（窗口自首次尝试起算、第 max 次失败仍 401、
 * 其后 429 + Retry-After、成功清零、非鉴权异常只释放预占名额）。
 */
export class PrismaLoginRateLimiter implements LoginRateLimiter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async reserve(source: string): Promise<RateLimitDecision> {
    const now = this.now();
    // 顺手清理已过期窗口的行，避免表无限增长（失败不影响主流程）
    void this.prisma.loginThrottle
      .deleteMany({ where: { windowStart: { lt: new Date(now - this.windowMs) } } })
      .catch(() => undefined);

    return this.mutateEntry(source, (entry, current) => {
      const { decision, entry: next } = reserveAttempt(entry, current, this.max, this.windowMs);
      return { next, result: decision };
    });
  }

  async completeFailure(source: string): Promise<void> {
    await this.mutateEntry(source, (entry, current) => ({
      next: recordFailure(entry, current, this.windowMs),
      result: undefined,
    }));
  }

  async completeSuccess(source: string): Promise<void> {
    await this.prisma.loginThrottle.deleteMany({ where: { source } });
  }

  async release(source: string): Promise<void> {
    await this.mutateEntry(source, (entry, current) => ({
      next: recordRelease(entry, current, this.windowMs),
      result: undefined,
    }));
  }

  /** 事务内锁定来源行并写入变更后的状态；next 为 null 时删除该行。 */
  private async mutateEntry<T>(
    source: string,
    decide: (entry: ThrottleEntry | null, now: number) => { next: ThrottleEntry | null; result: T },
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const now = this.now();
      // 单条 upsert ... RETURNING 同时完成「建行 / 取回当前值 / 加行锁」：
      // 不再分 INSERT + SELECT 两步，避免过期行被并发清理（prune）后 SELECT 取空、UPDATE 影响 0 行而丢状态
      const rows = await tx.$queryRaw<ThrottleRow[]>`
        INSERT INTO "LoginThrottle" ("source", "windowStart", "failures", "inFlight")
        VALUES (${source}, ${new Date(now)}, 0, 0)
        ON CONFLICT ("source") DO UPDATE SET "source" = EXCLUDED."source"
        RETURNING "windowStart", "failures", "inFlight"
      `;
      const row = rows[0];
      const entry: ThrottleEntry | null = row
        ? { windowStart: row.windowStart.getTime(), failures: row.failures, inFlight: row.inFlight }
        : null;
      const { next, result } = decide(entry, now);
      if (next === null) {
        await tx.$executeRaw`DELETE FROM "LoginThrottle" WHERE "source" = ${source}`;
      } else {
        await tx.$executeRaw`
          UPDATE "LoginThrottle"
          SET "windowStart" = ${new Date(next.windowStart)},
              "failures" = ${next.failures},
              "inFlight" = ${next.inFlight}
          WHERE "source" = ${source}
        `;
      }
      return result;
    });
  }
}
