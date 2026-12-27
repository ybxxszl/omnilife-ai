import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LoginRateLimiter } from '../../src/auth/rate-limiter';

test('窗口内前 max 次失败放行（401），达到上限后拒绝（429）并给 Retry-After', () => {
  let now = 1_000_000;
  const limiter = new LoginRateLimiter(3, 60_000, () => now);

  for (let i = 0; i < 3; i += 1) {
    assert.equal(limiter.check('1.2.3.4').allowed, true);
    limiter.recordFailure('1.2.3.4');
  }
  const decision = limiter.check('1.2.3.4');
  assert.equal(decision.allowed, false);
  assert.equal(decision.retryAfterSec, 60);

  now += 15_000;
  const later = limiter.check('1.2.3.4');
  assert.equal(later.allowed, false);
  assert.equal(later.retryAfterSec, 45);

  // 其它来源不受影响
  assert.equal(limiter.check('5.6.7.8').allowed, true);
});

test('窗口自首次失败起算，过期后计数清零并重新开窗', () => {
  let now = 0;
  const limiter = new LoginRateLimiter(2, 10_000, () => now);

  limiter.recordFailure('ip');
  now = 9_000;
  limiter.recordFailure('ip');
  assert.equal(limiter.check('ip').allowed, false);
  assert.equal(limiter.check('ip').retryAfterSec, 1);

  now = 10_000;
  assert.equal(limiter.check('ip').allowed, true);
  // 新窗口从再下一次失败重新起算
  now = 10_001;
  limiter.recordFailure('ip');
  now = 20_001;
  assert.equal(limiter.check('ip').allowed, true);
});

test('成功登录清零计数与窗口', () => {
  let now = 0;
  const limiter = new LoginRateLimiter(2, 10_000, () => now);
  limiter.recordFailure('ip');
  limiter.recordFailure('ip');
  assert.equal(limiter.check('ip').allowed, false);
  limiter.reset('ip');
  assert.equal(limiter.check('ip').allowed, true);
  limiter.recordFailure('ip');
  limiter.recordFailure('ip');
  assert.equal(limiter.check('ip').allowed, false);
});

test('Retry-After 最小为 1 秒', () => {
  let now = 0;
  const limiter = new LoginRateLimiter(1, 1_500, () => now);
  limiter.recordFailure('ip');
  now = 1_400;
  assert.equal(limiter.check('ip').allowed, false);
  assert.equal(limiter.check('ip').retryAfterSec, 1);
});
