import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LeaseKeeper } from '../../src/jobs/lease';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('LeaseKeeper：按间隔以当前租约值续期并更新截止时间，stop 后不再续期', async () => {
  const initial = new Date('2027-01-01T00:00:00.000Z');
  const seen: string[] = [];
  let maxConcurrent = 0;
  let active = 0;
  let renewCalls = 0;
  const keeper = new LeaseKeeper({
    initialUntil: initial,
    leaseMs: 60_000,
    intervalMs: 5,
    renew: async (currentUntil) => {
      renewCalls += 1;
      active += 1;
      maxConcurrent = Math.max(maxConcurrent, active);
      seen.push(currentUntil.toISOString());
      await delay(15);
      active -= 1;
      return new Date(currentUntil.getTime() + 60_000);
    },
  });
  keeper.start();
  await delay(60);
  await keeper.stop();
  assert.ok(renewCalls >= 2, `应至少续期两次，实际 ${renewCalls}`);
  assert.equal(maxConcurrent, 1);
  assert.equal(seen[0], initial.toISOString());
  for (let index = 1; index < seen.length; index += 1) {
    assert.equal(seen[index], new Date(initial.getTime() + 60_000 * index).toISOString());
  }
  assert.equal(keeper.until.toISOString(), new Date(initial.getTime() + 60_000 * renewCalls).toISOString());
  const callsAfterStop = renewCalls;
  await delay(30);
  assert.equal(renewCalls, callsAfterStop);
  keeper.start();
  await delay(20);
  assert.equal(renewCalls, callsAfterStop);
});

test('LeaseKeeper：续期返回 null（租约丢失）时停止续期并回调 onLost', async () => {
  let lost = 0;
  let renewCalls = 0;
  const keeper = new LeaseKeeper({
    initialUntil: new Date(),
    leaseMs: 1000,
    intervalMs: 5,
    renew: async () => {
      renewCalls += 1;
      return null;
    },
    onLost: () => {
      lost += 1;
    },
  });
  keeper.start();
  await delay(40);
  await keeper.stop();
  assert.equal(lost, 1);
  assert.equal(renewCalls, 1);
});

test('LeaseKeeper：续期异常回调 onError 并继续尝试，后续成功更新截止时间', async () => {
  const initial = new Date('2027-01-01T00:00:00.000Z');
  const errors: unknown[] = [];
  let calls = 0;
  const keeper = new LeaseKeeper({
    initialUntil: initial,
    leaseMs: 60_000,
    intervalMs: 5,
    renew: async (currentUntil) => {
      calls += 1;
      if (calls === 1) throw new Error('db down');
      return new Date(currentUntil.getTime() + 60_000);
    },
    onError: (error) => {
      errors.push(error);
    },
  });
  keeper.start();
  await delay(40);
  await keeper.stop();
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, 'db down');
  assert.ok(keeper.until.getTime() >= initial.getTime() + 60_000);
});

test('LeaseKeeper：stop 等待在途续期，续期成功后的截止时间同步给调用方', async () => {
  const initial = new Date('2027-01-01T00:00:00.000Z');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let renewCalls = 0;
  const keeper = new LeaseKeeper({
    initialUntil: initial,
    leaseMs: 60_000,
    intervalMs: 5,
    renew: async (currentUntil) => {
      renewCalls += 1;
      await gate;
      return new Date(currentUntil.getTime() + 60_000);
    },
  });
  keeper.start();
  await delay(12);
  let stopped = false;
  const stopPromise = keeper.stop().then(() => {
    stopped = true;
  });
  await delay(15);
  assert.equal(stopped, false);
  assert.equal(renewCalls, 1);
  release();
  await stopPromise;
  assert.equal(stopped, true);
  assert.equal(keeper.until.toISOString(), new Date(initial.getTime() + 60_000).toISOString());
  await delay(20);
  assert.equal(renewCalls, 1);
});
