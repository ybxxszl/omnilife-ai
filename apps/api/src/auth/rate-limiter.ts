export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSec?: number;
}

interface WindowEntry {
  windowStart: number;
  /** 已完成的失败次数 */
  failures: number;
  /** 尚未完成校验的并发尝试数（预占名额） */
  inFlight: number;
}

const PRUNE_THRESHOLD = 1024;

/**
 * 登录失败节流（D-015、D-019）：按来源 IP 的单实例内存固定窗口。
 * 窗口自该来源首次尝试（首次失败同刻）起算；窗口内前 max 次失败均放行（由调用方返回 401），
 * 计数达到 max 后该窗口内后续请求直接拒绝（429 + Retry-After）；窗口过期或登录成功清零。
 * 并发请求在哈希校验前先预占名额（reserve），避免异步校验期间突发请求全部穿过上限。
 * 已知限制（影响极小）：预占不绑定单次请求身份；并发期间若其中一个请求登录成功并清零窗口，
 * 其余在途请求随后失败会以新窗口记 1 次失败（不会造成上限被突破）。
 */
export class LoginRateLimiter {
  private readonly entries = new Map<string, WindowEntry>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private liveEntry(source: string, current: number): WindowEntry | undefined {
    const entry = this.entries.get(source);
    if (!entry) return undefined;
    if (current - entry.windowStart >= this.windowMs) {
      this.entries.delete(source);
      return undefined;
    }
    return entry;
  }

  private prune(current: number): void {
    if (this.entries.size <= PRUNE_THRESHOLD) return;
    for (const [source, entry] of this.entries) {
      if (current - entry.windowStart >= this.windowMs) this.entries.delete(source);
    }
  }

  /** 校验开始前预占一次尝试名额；返回不允许时应直接 429，不得继续校验账密。 */
  reserve(source: string): RateLimitDecision {
    const current = this.now();
    this.prune(current);
    let entry = this.liveEntry(source, current);
    if (!entry) {
      entry = { windowStart: current, failures: 0, inFlight: 0 };
      this.entries.set(source, entry);
    }
    if (entry.failures + entry.inFlight >= this.max) {
      const remainingMs = entry.windowStart + this.windowMs - current;
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)) };
    }
    entry.inFlight += 1;
    return { allowed: true };
  }

  /** 校验失败：释放预占名额并累计一次失败。 */
  completeFailure(source: string): void {
    const current = this.now();
    const entry = this.liveEntry(source, current);
    if (!entry) {
      this.entries.set(source, { windowStart: current, failures: 1, inFlight: 0 });
      return;
    }
    entry.inFlight = Math.max(0, entry.inFlight - 1);
    entry.failures += 1;
  }

  /** 校验成功：清零计数与窗口（含并发预占名额）。 */
  completeSuccess(source: string): void {
    this.entries.delete(source);
  }

  /** 校验中途发生非鉴权异常：只释放预占名额，不计失败。 */
  release(source: string): void {
    const current = this.now();
    const entry = this.liveEntry(source, current);
    if (!entry) return;
    entry.inFlight = Math.max(0, entry.inFlight - 1);
    if (entry.failures === 0 && entry.inFlight === 0) {
      this.entries.delete(source);
    }
  }
}
