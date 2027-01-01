import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  computeNextRunAt,
  parseCronSchedule,
  validateCronSchedule,
  validateTimezone,
} from '../../src/jobs/cron';

test('cron 校验：合法表达式规范化（去空白、折叠空格）', () => {
  assert.equal(validateCronSchedule('* * * * *'), '* * * * *');
  assert.equal(validateCronSchedule('  0   1 * * *  '), '0 1 * * *');
  assert.equal(validateCronSchedule('*/5 * * * *'), '*/5 * * * *');
  assert.equal(validateCronSchedule('0 9 * * 1-5'), '0 9 * * 1-5');
  assert.equal(validateCronSchedule('30 8 1,15 * *'), '30 8 1,15 * *');
  assert.equal(validateCronSchedule('0 0 29 2 *'), '0 0 29 2 *');
  assert.equal(validateCronSchedule('0 0 * * 7'), '0 0 * * 7');
  assert.equal(validateCronSchedule('5-55/10 * * * *'), '5-55/10 * * * *');
  assert.equal(validateCronSchedule('10/15 * * * *'), '10/15 * * * *');
  assert.equal(validateCronSchedule('0 0 * * 0,6'), '0 0 * * 0,6');
});

test('cron 校验：非法表达式拒绝', () => {
  const invalid: unknown[] = [
    '',
    '   ',
    '* * * *',
    '* * * * * *',
    '60 * * * *',
    '* 24 * * *',
    '* * 0 * *',
    '* * 32 * *',
    '* * * 13 *',
    '* * * * 8',
    '*/0 * * * *',
    '1-5/0 * * * *',
    '5-1 * * * *',
    'MON * * * *',
    '* * * * ?',
    '* * * * 1#2',
    '0 0 L * *',
    '*/ * * * *',
    'abc',
    '1,,2 * * * *',
    '1-* * * * *',
    '*/5/2 * * * *',
    null,
    123,
    'x'.repeat(121),
  ];
  for (const value of invalid) {
    assert.equal(validateCronSchedule(value), null, `应拒绝 ${String(value)}`);
  }
});

test('cron 校验：时区仅支持 Asia/Shanghai 与 UTC', () => {
  assert.equal(validateTimezone('Asia/Shanghai'), 'Asia/Shanghai');
  assert.equal(validateTimezone('UTC'), 'UTC');
  assert.equal(validateTimezone('America/New_York'), null);
  assert.equal(validateTimezone('Asia/Shanghai '), null);
  assert.equal(validateTimezone(undefined), null);
});

test('下次执行时间：每分钟、带秒的 after 与步长', () => {
  assert.equal(
    computeNextRunAt('* * * * *', 'UTC', new Date('2027-01-01T00:00:00Z'))?.toISOString(),
    '2027-01-01T00:01:00.000Z',
  );
  // 严格晚于 after：落在分钟中间时取下一分钟边界
  assert.equal(
    computeNextRunAt('* * * * *', 'UTC', new Date('2027-01-01T00:00:30Z'))?.toISOString(),
    '2027-01-01T00:01:00.000Z',
  );
  assert.equal(
    computeNextRunAt('*/15 * * * *', 'UTC', new Date('2027-01-01T00:07:00Z'))?.toISOString(),
    '2027-01-01T00:15:00.000Z',
  );
  assert.equal(
    computeNextRunAt('10/20 * * * *', 'UTC', new Date('2027-01-01T00:00:00Z'))?.toISOString(),
    '2027-01-01T00:10:00.000Z',
  );
  assert.equal(
    computeNextRunAt('10/20 * * * *', 'UTC', new Date('2027-01-01T00:10:00Z'))?.toISOString(),
    '2027-01-01T00:30:00.000Z',
  );
});

test('下次执行时间：Asia/Shanghai 固定 UTC+8 与 UTC 的差异', () => {
  // 上海 2027-01-01 00:30 = UTC 2026-12-31 16:30；下一次 01:00 为 UTC 2026-12-31 17:00
  assert.equal(
    computeNextRunAt('0 1 * * *', 'Asia/Shanghai', new Date('2026-12-31T16:30:00Z'))?.toISOString(),
    '2026-12-31T17:00:00.000Z',
  );
  // 恰好命中 01:00 时取次日
  assert.equal(
    computeNextRunAt('0 1 * * *', 'Asia/Shanghai', new Date('2026-12-31T17:00:00Z'))?.toISOString(),
    '2027-01-01T17:00:00.000Z',
  );
  assert.equal(
    computeNextRunAt('0 1 * * *', 'UTC', new Date('2027-01-01T00:00:00Z'))?.toISOString(),
    '2027-01-01T01:00:00.000Z',
  );
});

test('下次执行时间：周限定、日/周或语义与闰年 2 月 29 日', () => {
  // 2027-01-01 为周五；上海本地 10:00 之后下一个工作日 9:00 为周一 1 月 4 日（UTC 1 月 4 日 01:00）
  assert.equal(
    computeNextRunAt('0 9 * * 1-5', 'Asia/Shanghai', new Date('2027-01-01T02:00:00Z'))?.toISOString(),
    '2027-01-04T01:00:00.000Z',
  );
  // 日与周同时限定按「或」：周一或 15 日；周五之后先命中周一 1 月 4 日 00:00（上海）
  assert.equal(
    computeNextRunAt('0 0 15 * 1', 'Asia/Shanghai', new Date('2027-01-01T00:00:00Z'))?.toISOString(),
    '2027-01-03T16:00:00.000Z',
  );
  // 7 等价于周日：周五之后命中 2027-01-03 周日 00:00 UTC
  assert.equal(
    computeNextRunAt('0 0 * * 7', 'UTC', new Date('2027-01-01T00:00:00Z'))?.toISOString(),
    '2027-01-03T00:00:00.000Z',
  );
  // 2 月 29 日：下一个闰年 2028 年（上海 00:00 = UTC 前一日 16:00）
  assert.equal(
    computeNextRunAt('0 0 29 2 *', 'Asia/Shanghai', new Date('2027-01-01T00:00:00Z'))?.toISOString(),
    '2028-02-28T16:00:00.000Z',
  );
});

test('下次执行时间：非法表达式与 8 年内无匹配返回 null', () => {
  assert.equal(computeNextRunAt('bad', 'UTC', new Date('2027-01-01T00:00:00Z')), null);
  assert.equal(computeNextRunAt('0 0 31 2 *', 'UTC', new Date('2027-01-01T00:00:00Z')), null);
  assert.equal(parseCronSchedule('0 0 * * 7')?.dow.has(0), true);
  assert.equal(parseCronSchedule('0 0 * * 7')?.dow.has(7), false);
});
