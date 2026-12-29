import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LoginRateLimiter } from '../../src/auth/rate-limiter';

test('窗口内前 max 次失败放行（401），达到上限后拒绝（429）并给 Retry-After', () => {
  let now = 1_000_000;
  const limiter = new LoginRateLimiter(3, 60_000, () => now);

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
  const limiter = new LoginRateLimiter(2, 10_000, () => now);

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
  const limiter = new LoginRateLimiter(2, 10_000, () => now);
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
  const limiter = new LoginRateLimiter(3, 60_000, () => now);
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
  const limiter = new LoginRateLimiter(1, 1_500, () => now);
  limiter.reserve('ip');
  limiter.completeFailure('ip');
  now = 1_400;
  const denied = limiter.reserve('ip');
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterSec, 1);
});
