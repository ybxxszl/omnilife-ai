export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSec?: number;
}

interface WindowEntry {
  windowStart: number;
  count: number;
}

/**
 * 登录失败节流（D-015、D-019）：按来源 IP 的单实例内存固定窗口。
 * 窗口自该来源首次失败起算；窗口内前 max 次失败均放行（由调用方返回 401），
 * 计数达到 max 后该窗口内后续请求直接拒绝（429 + Retry-After）；窗口过期或登录成功清零。
 */
export class LoginRateLimiter {
  private readonly entries = new Map<string, WindowEntry>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  check(source: string): RateLimitDecision {
    const current = this.now();
    const entry = this.entries.get(source);
    if (!entry) return { allowed: true };
    if (current - entry.windowStart >= this.windowMs) {
      this.entries.delete(source);
      return { allowed: true };
    }
    if (entry.count >= this.max) {
      const remainingMs = entry.windowStart + this.windowMs - current;
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)) };
    }
    return { allowed: true };
  }

  recordFailure(source: string): void {
    const current = this.now();
    const entry = this.entries.get(source);
    if (!entry || current - entry.windowStart >= this.windowMs) {
      this.entries.set(source, { windowStart: current, count: 1 });
      return;
    }
    entry.count += 1;
  }

  reset(source: string): void {
    this.entries.delete(source);
  }
}
