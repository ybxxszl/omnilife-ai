export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSec?: number;
}

/** 单个来源 IP 的节流窗口状态（D-015、D-019）：窗口自首次尝试（预占名额）起算。 */
export interface ThrottleEntry {
  windowStart: number;
  failures: number;
  inFlight: number;
}

/**
 * 登录节流存储接口（D-039）：生产实现为数据库存储（PrismaLoginRateLimiter），
 * 多实例共享数据库时计数互通；语义与 D-015/D-019 一致。
 */
export interface LoginRateLimiter {
  /** 校验开始前预占一次尝试名额；返回不允许时应直接 429，不得继续校验账密。 */
  reserve(source: string): Promise<RateLimitDecision>;
  /** 校验失败：释放预占名额并累计一次失败。 */
  completeFailure(source: string): Promise<void>;
  /** 校验成功：清零计数与窗口（含并发预占名额）。 */
  completeSuccess(source: string): Promise<void>;
  /** 校验中途发生非鉴权异常：只释放预占名额，不计失败。 */
  release(source: string): Promise<void>;
}

function isWindowExpired(entry: ThrottleEntry, now: number, windowMs: number): boolean {
  return now - entry.windowStart >= windowMs;
}

function retryAfterSec(windowStart: number, now: number, windowMs: number): number {
  return Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
}

/** 纯逻辑：尝试前预占名额；窗口过期或无记录则开新窗口，名额已满则拒绝并给出 Retry-After。 */
export function reserveAttempt(
  entry: ThrottleEntry | null,
  now: number,
  max: number,
  windowMs: number,
): { decision: RateLimitDecision; entry: ThrottleEntry } {
  if (!entry || isWindowExpired(entry, now, windowMs)) {
    return { decision: { allowed: true }, entry: { windowStart: now, failures: 0, inFlight: 1 } };
  }
  if (entry.failures + entry.inFlight >= max) {
    return {
      decision: { allowed: false, retryAfterSec: retryAfterSec(entry.windowStart, now, windowMs) },
      entry,
    };
  }
  return { decision: { allowed: true }, entry: { ...entry, inFlight: entry.inFlight + 1 } };
}

/** 纯逻辑：校验失败，释放预占名额并累计一次失败；窗口过期则按新窗口记 1 次失败。 */
export function recordFailure(entry: ThrottleEntry | null, now: number, windowMs: number): ThrottleEntry {
  if (!entry || isWindowExpired(entry, now, windowMs)) {
    return { windowStart: now, failures: 1, inFlight: 0 };
  }
  return { ...entry, failures: entry.failures + 1, inFlight: Math.max(0, entry.inFlight - 1) };
}

/** 纯逻辑：非鉴权异常只释放预占名额、不计失败；窗口过期或计数全空时返回 null（清除记录）。 */
export function recordRelease(entry: ThrottleEntry | null, now: number, windowMs: number): ThrottleEntry | null {
  if (!entry || isWindowExpired(entry, now, windowMs)) return null;
  const next = { ...entry, inFlight: Math.max(0, entry.inFlight - 1) };
  return next.failures === 0 && next.inFlight === 0 ? null : next;
}
