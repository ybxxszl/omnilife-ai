import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  INBOX_BULK_MAX,
  INBOX_CURSOR_MAX,
  INBOX_DEFAULT_LIMIT,
  INBOX_EXPORT_MAX,
  INBOX_MAX_LIMIT,
  INBOX_QUERY_MAX,
  INBOX_TASK_FILTER_MAX,
  INBOX_TIME_PARAM_MAX,
  TASK_MAX_RETRIES,
  TASK_NAME_MAX,
  TASK_PROMPT_MAX,
  TASK_RUNS_DEFAULT_LIMIT,
  TASK_RUNS_MAX_LIMIT,
  parseBooleanParam,
  parseInboxBulkIds,
  parseInboxCursorParam,
  parseInboxQueryParam,
  parseInboxTaskFilterParam,
  parseInboxTimeParam,
  parseLimitParam,
  parseTaskMaxRetries,
  parseTaskModel,
  validateTaskDelivery,
  validateTaskEnabled,
  validateTaskName,
  validateTaskPrompt,
} from '../../src/jobs/scheduled-tasks-input';

test('任务名称：去空白 1–50 字符且无控制字符', () => {
  assert.equal(validateTaskName('  每日简报  '), '每日简报');
  assert.equal(validateTaskName('a'.repeat(TASK_NAME_MAX)), 'a'.repeat(TASK_NAME_MAX));
  assert.equal(validateTaskName(''), null);
  assert.equal(validateTaskName('   '), null);
  assert.equal(validateTaskName('a'.repeat(TASK_NAME_MAX + 1)), null);
  assert.equal(validateTaskName('每日\n简报'), null);
  assert.equal(validateTaskName('每日\u0000简报'), null);
  assert.equal(validateTaskName(123), null);
  assert.equal(validateTaskName(null), null);
});

test('任务指令：去空白 1–2000 字符，允许换行与制表，拒绝其他控制字符', () => {
  assert.equal(validateTaskPrompt('  总结今天的工作\n- 第一项\t细节  '), '总结今天的工作\n- 第一项\t细节');
  assert.equal(validateTaskPrompt('a'.repeat(TASK_PROMPT_MAX)), 'a'.repeat(TASK_PROMPT_MAX));
  assert.equal(validateTaskPrompt(''), null);
  assert.equal(validateTaskPrompt('   '), null);
  assert.equal(validateTaskPrompt('a'.repeat(TASK_PROMPT_MAX + 1)), null);
  assert.equal(validateTaskPrompt('指令\u0007响铃'), null);
  assert.equal(validateTaskPrompt('指令\u0000'), null);
  assert.equal(validateTaskPrompt(['a']), null);
});

test('投递方式与启用开关：仅接受约定取值', () => {
  assert.equal(validateTaskDelivery('none'), 'none');
  assert.equal(validateTaskDelivery('inbox'), 'inbox');
  assert.equal(validateTaskDelivery('email'), null);
  assert.equal(validateTaskDelivery(1), null);
  assert.equal(validateTaskEnabled(true), true);
  assert.equal(validateTaskEnabled(false), false);
  assert.equal(validateTaskEnabled('true'), null);
  assert.equal(validateTaskEnabled(1), null);
});

test('分页条数：默认值、边界与非法值', () => {
  assert.equal(parseLimitParam(undefined, TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT), 20);
  assert.equal(parseLimitParam('1', TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT), 1);
  assert.equal(parseLimitParam('100', TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT), 100);
  assert.equal(parseLimitParam(50, TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT), 50);
  assert.equal(parseLimitParam('0', TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT), null);
  assert.equal(parseLimitParam('101', TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT), null);
  assert.equal(parseLimitParam('abc', TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT), null);
  assert.equal(parseLimitParam('1.5', TASK_RUNS_DEFAULT_LIMIT, TASK_RUNS_MAX_LIMIT), null);
  assert.equal(parseLimitParam(undefined, INBOX_DEFAULT_LIMIT, INBOX_MAX_LIMIT), 20);
  assert.equal(parseLimitParam('100', INBOX_DEFAULT_LIMIT, INBOX_MAX_LIMIT), 100);
  assert.equal(parseLimitParam('101', INBOX_DEFAULT_LIMIT, INBOX_MAX_LIMIT), null);
});

test('布尔查询参数：未提供返回 undefined，非法返回 null', () => {
  assert.equal(parseBooleanParam(undefined), undefined);
  assert.equal(parseBooleanParam('true'), true);
  assert.equal(parseBooleanParam('false'), false);
  assert.equal(parseBooleanParam(true), true);
  assert.equal(parseBooleanParam(false), false);
  assert.equal(parseBooleanParam('1'), null);
  assert.equal(parseBooleanParam(1), null);
  assert.equal(parseBooleanParam('yes'), null);
});

test('收件箱搜索关键词（D-065）：空白视为未提供，去空白后 1–100 字符且无控制字符', () => {
  assert.equal(parseInboxQueryParam(undefined), undefined);
  assert.equal(parseInboxQueryParam(''), undefined);
  assert.equal(parseInboxQueryParam('   '), undefined);
  assert.equal(parseInboxQueryParam('  每日简报  '), '每日简报');
  assert.equal(parseInboxQueryParam('Daily'), 'Daily');
  assert.equal(parseInboxQueryParam('a'.repeat(INBOX_QUERY_MAX)), 'a'.repeat(INBOX_QUERY_MAX));
  assert.equal(parseInboxQueryParam('a'.repeat(INBOX_QUERY_MAX + 1)), null);
  assert.equal(parseInboxQueryParam('简报\n第二行'), null);
  assert.equal(parseInboxQueryParam('简报\u0000'), null);
  assert.equal(parseInboxQueryParam(['a', 'b']), null);
  assert.equal(parseInboxQueryParam(123), null);
});

test('收件箱游标（D-065）：未提供返回 undefined，非空且 ≤ 100 字符无控制字符', () => {
  assert.equal(parseInboxCursorParam(undefined), undefined);
  assert.equal(parseInboxCursorParam('  item-1  '), 'item-1');
  assert.equal(parseInboxCursorParam('a'.repeat(INBOX_CURSOR_MAX)), 'a'.repeat(INBOX_CURSOR_MAX));
  assert.equal(parseInboxCursorParam('a'.repeat(INBOX_CURSOR_MAX + 1)), null);
  assert.equal(parseInboxCursorParam(''), null);
  assert.equal(parseInboxCursorParam('   '), null);
  assert.equal(parseInboxCursorParam('item\u0000'), null);
  assert.equal(parseInboxCursorParam(['a', 'b']), null);
  assert.equal(parseInboxCursorParam(1), null);
});

test('收件箱按任务筛选（D-066）：未提供返回 undefined，none 或非空 ≤ 100 字符无控制字符', () => {
  assert.equal(parseInboxTaskFilterParam(undefined), undefined);
  assert.equal(parseInboxTaskFilterParam('  task-1  '), 'task-1');
  assert.equal(parseInboxTaskFilterParam('none'), 'none');
  assert.equal(parseInboxTaskFilterParam('a'.repeat(INBOX_TASK_FILTER_MAX)), 'a'.repeat(INBOX_TASK_FILTER_MAX));
  assert.equal(parseInboxTaskFilterParam('a'.repeat(INBOX_TASK_FILTER_MAX + 1)), null);
  assert.equal(parseInboxTaskFilterParam(''), null);
  assert.equal(parseInboxTaskFilterParam('   '), null);
  assert.equal(parseInboxTaskFilterParam('task\u0000'), null);
  assert.equal(parseInboxTaskFilterParam(['task-1']), null);
  assert.equal(parseInboxTaskFilterParam(1), null);
});

test('收件箱批量删除 id 列表（D-066）：1–100 个非空去重 id，非法返回 null', () => {
  assert.equal(INBOX_BULK_MAX, 100);
  assert.equal(INBOX_EXPORT_MAX, 2000);
  assert.deepEqual(parseInboxBulkIds(['  a  ', 'b', 'a']), ['a', 'b']);
  assert.deepEqual(parseInboxBulkIds(['a'.repeat(INBOX_CURSOR_MAX)]), ['a'.repeat(INBOX_CURSOR_MAX)]);
  assert.deepEqual(
    parseInboxBulkIds(Array.from({ length: INBOX_BULK_MAX }, (_, index) => `id-${index}`))?.length,
    INBOX_BULK_MAX,
  );
  assert.equal(parseInboxBulkIds([]), null);
  assert.equal(parseInboxBulkIds('a'), null);
  assert.equal(parseInboxBulkIds(null), null);
  assert.equal(parseInboxBulkIds(undefined), null);
  assert.equal(parseInboxBulkIds(['a', 1]), null);
  assert.equal(parseInboxBulkIds(['']), null);
  assert.equal(parseInboxBulkIds(['   ']), null);
  assert.equal(parseInboxBulkIds(['a'.repeat(INBOX_CURSOR_MAX + 1)]), null);
  assert.equal(parseInboxBulkIds(['a\u0000b']), null);
  assert.equal(
    parseInboxBulkIds(Array.from({ length: INBOX_BULK_MAX + 1 }, (_, index) => `id-${index}`)),
    null,
  );
});

test('任务级模型覆盖（D-067）：null/空白清除，合法模型名去空白，其余非法', () => {
  assert.deepEqual(parseTaskModel(null), { ok: true, value: null });
  assert.deepEqual(parseTaskModel(''), { ok: true, value: null });
  assert.deepEqual(parseTaskModel('   '), { ok: true, value: null });
  assert.deepEqual(parseTaskModel('  gpt-4o-mini  '), { ok: true, value: 'gpt-4o-mini' });
  assert.deepEqual(parseTaskModel('a'.repeat(128)), { ok: true, value: 'a'.repeat(128) });
  assert.deepEqual(parseTaskModel('a'.repeat(129)), { ok: false });
  assert.deepEqual(parseTaskModel('bad\nmodel'), { ok: false });
  assert.deepEqual(parseTaskModel('bad\u0000model'), { ok: false });
  assert.deepEqual(parseTaskModel(123), { ok: false });
  assert.deepEqual(parseTaskModel(['gpt-4o']), { ok: false });
  assert.deepEqual(parseTaskModel(undefined), { ok: false });
});

test('失败自动重试次数（D-067）：未提供返回 undefined，整数 0–3 合法，其余非法', () => {
  assert.equal(TASK_MAX_RETRIES, 3);
  assert.equal(parseTaskMaxRetries(undefined), undefined);
  assert.equal(parseTaskMaxRetries(0), 0);
  assert.equal(parseTaskMaxRetries(1), 1);
  assert.equal(parseTaskMaxRetries(TASK_MAX_RETRIES), TASK_MAX_RETRIES);
  assert.equal(parseTaskMaxRetries(-1), null);
  assert.equal(parseTaskMaxRetries(TASK_MAX_RETRIES + 1), null);
  assert.equal(parseTaskMaxRetries(1.5), null);
  assert.equal(parseTaskMaxRetries('1'), null);
  assert.equal(parseTaskMaxRetries(null), null);
  assert.equal(parseTaskMaxRetries(true), null);
});

test('收件箱时间范围参数（D-068）：空白视为未提供，带时区 ISO 8601 合法，其余非法', () => {
  assert.equal(INBOX_TIME_PARAM_MAX, 40);
  assert.equal(parseInboxTimeParam(undefined), undefined);
  assert.equal(parseInboxTimeParam(''), undefined);
  assert.equal(parseInboxTimeParam('   '), undefined);
  assert.equal(parseInboxTimeParam('2027-01-01T00:00:00.000Z'), '2027-01-01T00:00:00.000Z');
  assert.equal(parseInboxTimeParam('  2027-01-01T08:00:00+08:00  '), '2027-01-01T08:00:00+08:00');
  assert.equal(parseInboxTimeParam('2027-01-01T00:00Z'), '2027-01-01T00:00Z');
  assert.equal(parseInboxTimeParam('2024-02-29T23:59:59.999Z'), '2024-02-29T23:59:59.999Z');
  assert.equal(parseInboxTimeParam('2027-02-29T00:00:00Z'), null);
  assert.equal(parseInboxTimeParam('2027-02-30T00:00:00Z'), null);
  assert.equal(parseInboxTimeParam('2027-13-01T00:00:00Z'), null);
  assert.equal(parseInboxTimeParam('2027-01-01T24:00:00Z'), null);
  assert.equal(parseInboxTimeParam('2027-01-01T00:00:00'), null);
  assert.equal(parseInboxTimeParam('2027-01-01'), null);
  assert.equal(parseInboxTimeParam('2027-01-01 00:00:00Z'), null);
  assert.equal(parseInboxTimeParam('2027-01-01T00:00:00+99:00'), null);
  assert.equal(parseInboxTimeParam('2027-01-01T00:00:00+14:30'), null);
  assert.equal(parseInboxTimeParam('2027-01-01T00:00:00Z\u0000'), null);
  assert.equal(parseInboxTimeParam('2'.repeat(INBOX_TIME_PARAM_MAX + 1)), null);
  assert.equal(parseInboxTimeParam(1700000000000), null);
  assert.equal(parseInboxTimeParam(['2027-01-01T00:00:00Z']), null);
});
