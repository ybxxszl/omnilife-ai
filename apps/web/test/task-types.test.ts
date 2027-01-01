import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  INBOX_PAGE_SIZE,
  INBOX_TASK_FILTER_ALL,
  INBOX_TASK_FILTER_NONE,
  TASK_DELIVERY_LABELS,
  TASK_MAX_RETRIES,
  TASK_RETRY_OPTIONS,
  TASK_RUN_STATUS_LABELS,
  TASK_TIMEZONE_OPTIONS,
  TASK_TRIGGER_LABELS,
  buildInboxQuery,
  describeInboxEmpty,
  describeTaskRetry,
  describeTaskRun,
  describeUnread,
  formatInboxExportName,
  formatTaskSchedule,
  formatTaskTime,
  highlightKeyword,
  localTimeToIso,
  validateInboxTimeRange,
  validateTaskForm,
  type TaskRunSummary,
} from '../src/lib/task-types';

test('定时任务文案映射（D-063）：投递方式、执行状态与触发方式', () => {
  assert.equal(TASK_DELIVERY_LABELS.none, '仅记录');
  assert.equal(TASK_DELIVERY_LABELS.inbox, '投递到收件箱');
  assert.equal(TASK_RUN_STATUS_LABELS.success, '已完成');
  assert.equal(TASK_RUN_STATUS_LABELS.failed, '失败');
  assert.equal(TASK_RUN_STATUS_LABELS.skipped, '已跳过');
  assert.equal(TASK_RUN_STATUS_LABELS.running, '执行中');
  assert.equal(TASK_TRIGGER_LABELS.schedule, '定时触发');
  assert.equal(TASK_TRIGGER_LABELS.manual, '手动触发');
  assert.deepEqual(
    TASK_TIMEZONE_OPTIONS.map((item) => item.value),
    ['Asia/Shanghai', 'UTC'],
  );
});

test('定时任务时间与调度展示：空值显示破折号，时间按北京时间格式化', () => {
  assert.equal(formatTaskTime(null), '—');
  assert.equal(formatTaskTime('2027-01-01T00:30:00.000Z'), '2027-01-01 08:30');
  assert.equal(formatTaskSchedule('0 8 * * *', 'Asia/Shanghai'), '0 8 * * * · Asia/Shanghai');
});

test('最近一次执行摘要：无记录、成功、失败与跳过', () => {
  const base: TaskRunSummary = {
    id: 'run-1',
    taskId: 'task-1',
    status: 'success',
    trigger: 'manual',
    startedAt: '2027-01-01T00:00:00.000Z',
    finishedAt: '2027-01-01T00:00:02.000Z',
    summary: '已生成回复（10 字）',
    error: null,
    conversationId: 'conv-1',
    inboxItemId: null,
  };
  assert.equal(describeTaskRun(null), '还没有执行过');
  assert.equal(describeTaskRun(base), '已完成：已生成回复（10 字）');
  assert.equal(describeTaskRun({ ...base, status: 'failed', summary: null, error: '任务执行失败' }), '失败：任务执行失败');
  assert.equal(describeTaskRun({ ...base, status: 'skipped', summary: '未配置模型，已跳过' }), '已跳过：未配置模型，已跳过');
  assert.equal(describeTaskRun({ ...base, status: 'success', summary: null }), '已完成');
});

test('收件箱未读文案', () => {
  assert.equal(describeUnread(0), '没有未读');
  assert.equal(describeUnread(3), '3 条未读');
});

test('收件箱查询串（D-065）：默认条数、关键词去空白与编码、游标按需附带', () => {
  assert.equal(INBOX_PAGE_SIZE, 20);
  assert.equal(buildInboxQuery(), 'limit=20');
  assert.equal(buildInboxQuery({ q: '   ' }), 'limit=20');
  assert.equal(buildInboxQuery({ q: '  每日简报  ' }), `limit=20&q=${encodeURIComponent('每日简报')}`);
  assert.equal(buildInboxQuery({ q: 'daily', cursor: 'item-1', limit: 5 }), 'limit=5&q=daily&cursor=item-1');
  assert.equal(buildInboxQuery({ q: '', cursor: null }), 'limit=20');
});

test('收件箱查询串（D-066）：任务筛选按需附带且与关键词、游标并存', () => {
  assert.equal(INBOX_TASK_FILTER_ALL, 'all');
  assert.equal(INBOX_TASK_FILTER_NONE, 'none');
  assert.equal(buildInboxQuery({ taskId: 'task-1' }), 'limit=20&taskId=task-1');
  assert.equal(buildInboxQuery({ taskId: 'none' }), 'limit=20&taskId=none');
  assert.equal(buildInboxQuery({ taskId: '   ' }), 'limit=20');
  assert.equal(buildInboxQuery({ q: 'daily', taskId: 'task-1', cursor: 'item-1', limit: 5 }), 'limit=5&q=daily&taskId=task-1&cursor=item-1');
});

test('收件箱导出文件名（D-066）：时间戳中的冒号与点替换为连字符', () => {
  assert.equal(
    formatInboxExportName('2027-01-01T11:22:33.000Z'),
    'inbox-export-2027-01-01T11-22-33-000Z.json',
  );
});

test('收件箱空态文案（D-065）：有关键词提示未找到匹配，否则提示收件箱为空', () => {
  const search = describeInboxEmpty(true);
  assert.equal(search.title, '没有找到匹配的收件箱内容。');
  assert.match(search.hint, /清空条件/);
  const empty = describeInboxEmpty(false);
  assert.equal(empty.title, '收件箱是空的。');
  assert.match(empty.hint, /投递到收件箱/);
});

test('任务表单基础校验：名称、指令、cron 5 段与助手', () => {
  const valid = { name: '每日简报', prompt: '总结昨天的工作', schedule: '0 8 * * *', agentId: 'agent-1' };
  assert.equal(validateTaskForm(valid), null);
  assert.match(validateTaskForm({ ...valid, name: '  ' }) ?? '', /名字/);
  assert.match(validateTaskForm({ ...valid, name: 'a'.repeat(51) }) ?? '', /最多 50/);
  assert.match(validateTaskForm({ ...valid, prompt: ' ' }) ?? '', /指令不能为空/);
  assert.match(validateTaskForm({ ...valid, prompt: 'a'.repeat(2001) }) ?? '', /最多 2000/);
  assert.match(validateTaskForm({ ...valid, schedule: '' }) ?? '', /不能为空/);
  assert.match(validateTaskForm({ ...valid, schedule: '0 8 * *' }) ?? '', /5 段/);
  assert.match(validateTaskForm({ ...valid, agentId: '' }) ?? '', /助手/);
});

test('任务表单增强校验（D-067）：模型覆盖长度与控制字符、失败自动重试 0–3 次', () => {
  const valid = { name: '每日简报', prompt: '总结昨天的工作', schedule: '0 8 * * *', agentId: 'agent-1' };
  assert.equal(validateTaskForm({ ...valid, model: '  gpt-4o-mini  ', maxRetries: 0 }), null);
  assert.equal(validateTaskForm({ ...valid, model: 'a'.repeat(128), maxRetries: TASK_MAX_RETRIES }), null);
  assert.match(validateTaskForm({ ...valid, model: 'a'.repeat(129) }) ?? '', /最多 128/);
  assert.match(validateTaskForm({ ...valid, model: 'bad\nmodel' }) ?? '', /控制字符/);
  assert.match(validateTaskForm({ ...valid, maxRetries: 4 }) ?? '', /0–3 次/);
  assert.match(validateTaskForm({ ...valid, maxRetries: -1 }) ?? '', /0–3 次/);
  assert.match(validateTaskForm({ ...valid, maxRetries: 1.5 }) ?? '', /0–3 次/);
  assert.deepEqual(
    TASK_RETRY_OPTIONS.map((item) => item.value),
    [0, 1, 2, 3],
  );
  assert.equal(TASK_MAX_RETRIES, 3);
});

test('重试状态文案（D-067）：待重试显示时间与次数，开启未触发显示次数，未开启不显示', () => {
  assert.equal(
    describeTaskRetry({ maxRetries: 2, retryCount: 1, retryAt: '2027-01-01T00:30:00.000Z' }),
    '待自动重试：2027-01-01 08:30（第 1 次）',
  );
  assert.equal(describeTaskRetry({ maxRetries: 2, retryCount: 0, retryAt: null }), '失败自动重试 2 次');
  assert.equal(describeTaskRetry({ maxRetries: 0, retryCount: 0, retryAt: null }), null);
});

test('收件箱查询串（D-068）：时间范围按需附带且与关键词、任务筛选、游标并存', () => {
  const from = '2027-01-01T00:00:00.000Z';
  const to = '2027-01-02T00:00:00.000Z';
  assert.equal(buildInboxQuery({ from }), `limit=20&from=${encodeURIComponent(from)}`);
  assert.equal(buildInboxQuery({ from, to }), `limit=20&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  assert.equal(buildInboxQuery({ from: '  ', to: null }), 'limit=20');
  assert.equal(
    buildInboxQuery({ q: 'daily', taskId: 'task-1', from, to, cursor: 'item-1', limit: 5 }),
    `limit=5&q=daily&taskId=task-1&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&cursor=item-1`,
  );
});

test('收件箱时间范围（D-068）：本地时间转 ISO、非法格式与顺序校验', () => {
  assert.equal(localTimeToIso(''), null);
  assert.equal(localTimeToIso('   '), null);
  assert.equal(localTimeToIso('2027-01-01'), null);
  assert.equal(localTimeToIso('2027-02-30T08:00'), null);
  assert.equal(localTimeToIso('2027-01-01T24:00'), null);
  assert.equal(localTimeToIso('2027-01-01T08:30'), new Date(2027, 0, 1, 8, 30, 0, 0).toISOString());
  assert.equal(localTimeToIso('2027-01-01T08:30:15'), new Date(2027, 0, 1, 8, 30, 15, 0).toISOString());
  assert.equal(validateInboxTimeRange('', ''), null);
  assert.equal(validateInboxTimeRange('2027-01-01T08:00', '2027-01-01T09:00'), null);
  assert.equal(validateInboxTimeRange('2027-01-01T09:00', '2027-01-01T09:00'), null);
  assert.match(validateInboxTimeRange('2027-01-01T10:00', '2027-01-01T09:00') ?? '', /不能晚于/);
  assert.match(validateInboxTimeRange('bad', '') ?? '', /格式不对/);
  assert.match(validateInboxTimeRange('', '2027-02-30T08:00') ?? '', /格式不对/);
});

test('关键词高亮分段（D-068）：大小写不敏感、按字面匹配、特殊字符不解释为正则', () => {
  assert.deepEqual(highlightKeyword('', '简报'), []);
  assert.deepEqual(highlightKeyword('每日简报', ''), [{ text: '每日简报', match: false }]);
  assert.deepEqual(highlightKeyword('每日简报', '   '), [{ text: '每日简报', match: false }]);
  assert.deepEqual(highlightKeyword('每日简报', '简报'), [
    { text: '每日', match: false },
    { text: '简报', match: true },
  ]);
  assert.deepEqual(highlightKeyword('Weekly REPORT weekly', 'weekly'), [
    { text: 'Weekly', match: true },
    { text: ' REPORT ', match: false },
    { text: 'weekly', match: true },
  ]);
  assert.deepEqual(highlightKeyword('a.b*c', '.'), [
    { text: 'a', match: false },
    { text: '.', match: true },
    { text: 'b*c', match: false },
  ]);
  assert.deepEqual(highlightKeyword('a.b*c', '.*'), [{ text: 'a.b*c', match: false }]);
  assert.deepEqual(highlightKeyword('a*b', '*'), [
    { text: 'a', match: false },
    { text: '*', match: true },
    { text: 'b', match: false },
  ]);
  assert.deepEqual(highlightKeyword('没有命中', '简报'), [{ text: '没有命中', match: false }]);
});
