import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  RateLimitDecision,
  ThrottleEntry,
  recordFailure,
  recordRelease,
  reserveAttempt,
} from '../../src/auth/rate-limiter';

/** 用纯逻辑函数驱动的内存状态机，等价于数据库存储按来源分行的状态。 */
function createHarness(max: number, windowMs: number, now: () => number) {
  const entries = new Map<string, ThrottleEntry>();
  return {
    reserve(source: string): RateLimitDecision {
      const result = reserveAttempt(entries.get(source) ?? null, now(), max, windowMs);
      entries.set(source, result.entry);
      return result.decision;
    },
    completeFailure(source: string): void {
      entries.set(source, recordFailure(entries.get(source) ?? null, now(), windowMs));
    },
    completeSuccess(source: string): void {
      entries.delete(source);
    },
    release(source: string): void {
      const next = recordRelease(entries.get(source) ?? null, now(), windowMs);
      if (next === null) entries.delete(source);
      else entries.set(source, next);
    },
  };
}

test('窗口内前 max 次失败放行（401），达到上限后拒绝（429）并给 Retry-After', () => {
  let now = 1_000_000;
  const limiter = createHarness(3, 60_000, () => now);

  for (let i = 0; i < 3; i += 1) {
    assert.equal(limiter.reserve('1.2.3.4').allowed, true);
    limiter.completeFailure('1.2.3.4');
  }
  const decision = limiter.reserve('1.2.3.4');
  assert.equal(decision.allowed, false);
  assert.equal(decision.retryAfterSec, 60);

  now += 15_000;
  const later = limiter.reserve('1.2.3.4');
  assert.equal(later.allowed, false);
  assert.equal(later.retryAfterSec, 45);

  // 其它来源不受影响
  assert.equal(limiter.reserve('5.6.7.8').allowed, true);
});

test('窗口自首次尝试起算，过期后计数清零并重新开窗', () => {
  let now = 0;
  const limiter = createHarness(2, 10_000, () => now);

  assert.equal(limiter.reserve('ip').allowed, true);
  limiter.completeFailure('ip');
  now = 9_000;
  assert.equal(limiter.reserve('ip').allowed, true);
  limiter.completeFailure('ip');
  const denied = limiter.reserve('ip');
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterSec, 1);

  now = 10_000;
  assert.equal(limiter.reserve('ip').allowed, true);
  limiter.completeFailure('ip');
  now = 10_001;
  assert.equal(limiter.reserve('ip').allowed, true);
});

test('成功登录清零计数与窗口', () => {
  const now = 0;
  const limiter = createHarness(2, 10_000, () => now);
  limiter.reserve('ip');
  limiter.completeFailure('ip');
  limiter.reserve('ip');
  limiter.completeFailure('ip');
  assert.equal(limiter.reserve('ip').allowed, false);
  limiter.completeSuccess('ip');
  assert.equal(limiter.reserve('ip').allowed, true);
  limiter.completeFailure('ip');
  assert.equal(limiter.reserve('ip').allowed, true);
});

test('并发突发：校验未完成时即预占名额，超出上限的并发请求直接拒绝', () => {
  const now = 0;
  const limiter = createHarness(3, 60_000, () => now);
  const first = limiter.reserve('ip');
  const second = limiter.reserve('ip');
  const third = limiter.reserve('ip');
  assert.equal(first.allowed && second.allowed && third.allowed, true);
  const fourth = limiter.reserve('ip');
  assert.equal(fourth.allowed, false);
  assert.equal(fourth.retryAfterSec, 60);

  // 其中一个失败后：failures=1, inFlight=2 → 仍占满 3 个名额
  limiter.completeFailure('ip');
  assert.equal(limiter.reserve('ip').allowed, false);

  // 非鉴权异常只释放名额、不计失败
  limiter.release('ip');
  limiter.release('ip');
  assert.equal(limiter.reserve('ip').allowed, true);
});

test('Retry-After 最小为 1 秒', () => {
  let now = 0;
  const limiter = createHarness(1, 1_500, () => now);
  limiter.reserve('ip');
  limiter.completeFailure('ip');
  now = 1_400;
  const denied = limiter.reserve('ip');
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterSec, 1);
});

test('过期窗口的失败/释放按新窗口处理，不污染新窗口计数', () => {
  const windowMs = 10_000;
  assert.deepEqual(recordFailure(null, 0, windowMs), { windowStart: 0, failures: 1, inFlight: 0 });
  const expired = recordFailure({ windowStart: 0, failures: 5, inFlight: 1 }, 10_000, windowMs);
  assert.deepEqual(expired, { windowStart: 10_000, failures: 1, inFlight: 0 });
  assert.equal(recordRelease({ windowStart: 0, failures: 2, inFlight: 1 }, 10_000, windowMs), null);
  assert.equal(recordRelease({ windowStart: 0, failures: 0, inFlight: 1 }, 5_000, windowMs), null);
  assert.deepEqual(recordRelease({ windowStart: 0, failures: 1, inFlight: 1 }, 5_000, windowMs), {
    windowStart: 0,
    failures: 1,
    inFlight: 0,
  });
});
