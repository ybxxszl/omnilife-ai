/** 定时任务与站内收件箱的展示类型与文案映射（D-063，REQ-20270101-scheduled-tasks；纯函数便于单测）。 */

import { formatDateTime } from './memory-format';

export type TaskDelivery = 'none' | 'inbox';
export type TaskRunStatus = 'running' | 'success' | 'failed' | 'skipped';
export type TaskRunTrigger = 'event' | 'schedule' | 'manual';

export interface TaskRunSummary {
  id: string;
  taskId: string;
  status: TaskRunStatus;
  trigger: TaskRunTrigger;
  startedAt: string;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  conversationId: string | null;
  inboxItemId: string | null;
}

export interface TaskAgentRef {
  id: string;
  slug: string;
  name: string;
  emoji: string;
}

export interface ScheduledTaskSummary {
  id: string;
  name: string;
  prompt: string;
  schedule: string;
  timezone: string;
  delivery: TaskDelivery;
  enabled: boolean;
  model: string | null;
  maxRetries: number;
  retryCount: number;
  retryAt: string | null;
  agentId: string;
  agent: TaskAgentRef;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastRun: TaskRunSummary | null;
}

export interface InboxItemSummary {
  id: string;
  title: string;
  content: string;
  taskId: string | null;
  taskName: string | null;
  runId: string | null;
  readAt: string | null;
  createdAt: string;
}

export const TASK_DELIVERY_LABELS: Record<TaskDelivery, string> = {
  none: '仅记录',
  inbox: '投递到收件箱',
};

export const TASK_RUN_STATUS_LABELS: Record<TaskRunStatus, string> = {
  running: '执行中',
  success: '已完成',
  failed: '失败',
  skipped: '已跳过',
};

export const TASK_TRIGGER_LABELS: Record<TaskRunTrigger, string> = {
  schedule: '定时触发',
  manual: '手动触发',
  event: '事件触发',
};

export const TASK_TIMEZONE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'Asia/Shanghai', label: 'Asia/Shanghai（北京时间）' },
  { value: 'UTC', label: 'UTC' },
];

/** 执行时间展示：空值显示破折号，其余按北京时间 `YYYY-MM-DD HH:mm`。 */
export function formatTaskTime(iso: string | null): string {
  return iso ? formatDateTime(iso) : '—';
}

/** 调度摘要：`0 8 * * * · Asia/Shanghai`。 */
export function formatTaskSchedule(schedule: string, timezone: string): string {
  return `${schedule} · ${timezone}`;
}

/** 最近一次执行摘要：优先错误，其次摘要，都没有时显示状态文案。 */
export function describeTaskRun(run: TaskRunSummary | null): string {
  if (!run) return '还没有执行过';
  const status = TASK_RUN_STATUS_LABELS[run.status] ?? run.status;
  if (run.status === 'failed') return `${status}：${run.error ?? '任务执行失败'}`;
  return `${status}${run.summary ? `：${run.summary}` : ''}`;
}

/** 收件箱未读文案。 */
export function describeUnread(unreadCount: number): string {
  return unreadCount > 0 ? `${unreadCount} 条未读` : '没有未读';
}

/** 收件箱每页条数（D-065）：与后端 `INBOX_DEFAULT_LIMIT` 一致。 */
export const INBOX_PAGE_SIZE = 20;

/** 收件箱任务筛选的「全部任务」与「来自已删除的任务」取值（D-066）。 */
export const INBOX_TASK_FILTER_ALL = 'all';
export const INBOX_TASK_FILTER_NONE = 'none';

export interface InboxQueryOptions {
  q?: string;
  taskId?: string | null;
  from?: string | null;
  to?: string | null;
  cursor?: string | null;
  limit?: number;
}

/**
 * 构造收件箱列表查询串（不含前导 `?`）：关键词去首尾空白后省略空值，
 * 任务筛选、时间范围（ISO 8601）、游标与条数按需附带（D-065、D-066、D-068）。
 */
export function buildInboxQuery(options: InboxQueryOptions = {}): string {
  const params = new URLSearchParams();
  params.set('limit', String(options.limit ?? INBOX_PAGE_SIZE));
  const q = (options.q ?? '').trim();
  if (q) params.set('q', q);
  const taskId = (options.taskId ?? '').trim();
  if (taskId) params.set('taskId', taskId);
  const from = (options.from ?? '').trim();
  if (from) params.set('from', from);
  const to = (options.to ?? '').trim();
  if (to) params.set('to', to);
  if (options.cursor) params.set('cursor', options.cursor);
  return params.toString();
}

const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * `datetime-local` 输入值（本地时间）转 ISO 8601 UTC 字符串（D-068）：
 * 空值或非法日期时间返回 null；用于收件箱 `from`/`to` 参数。
 */
export function localTimeToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = LOCAL_DATETIME.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  if (month < 1 || month > 12) return null;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute, second, 0);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/** 收件箱时间范围校验（D-068）：格式非法或开始晚于结束返回提示文案，合法返回 null。 */
export function validateInboxTimeRange(fromLocal: string, toLocal: string): string | null {
  const fromIso = localTimeToIso(fromLocal);
  const toIso = localTimeToIso(toLocal);
  if ((fromLocal.trim() && !fromIso) || (toLocal.trim() && !toIso)) return '时间格式不对，请重新选择。';
  if (fromIso && toIso && Date.parse(fromIso) > Date.parse(toIso)) return '开始时间不能晚于结束时间。';
  return null;
}

export interface HighlightPart {
  text: string;
  match: boolean;
}

/**
 * 关键词高亮分段（D-068）：按已应用关键词做大小写不敏感、按字面匹配（不解释正则），
 * 返回按顺序排列的 `{ text, match }` 片段；无关键词返回整段非匹配片段。
 */
export function highlightKeyword(text: string, keyword: string): HighlightPart[] {
  if (!text) return [];
  const needle = keyword.trim();
  if (!needle) return [{ text, match: false }];
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: HighlightPart[] = [];
  let index = 0;
  while (index < text.length) {
    const found = lowerText.indexOf(lowerNeedle, index);
    if (found === -1) {
      parts.push({ text: text.slice(index), match: false });
      break;
    }
    if (found > index) parts.push({ text: text.slice(index, found), match: false });
    parts.push({ text: text.slice(found, found + needle.length), match: true });
    index = found + needle.length;
  }
  return parts;
}

/** 收件箱导出文件名（D-066）：`inbox-export-<时间戳>.json`，时间戳中的 `:` 与 `.` 替换为 `-`。 */
export function formatInboxExportName(generatedAt: string): string {
  return `inbox-export-${generatedAt.replace(/[:.]/g, '-')}.json`;
}

/** 收件箱空态文案（D-065、D-066）：有关键词或筛选时提示未找到匹配，否则提示收件箱为空。 */
export function describeInboxEmpty(hasQuery: boolean): { title: string; hint: string } {
  return hasQuery
    ? {
        title: '没有找到匹配的收件箱内容。',
        hint: '换个关键词试试，或者清空条件查看全部。',
      }
    : {
        title: '收件箱是空的。',
        hint: '在平台管理的「定时任务」里把投递方式选成「投递到收件箱」，执行结果就会出现在这里。',
      };
}

/** 失败自动重试上限（D-067）：与后端 `TASK_MAX_RETRIES` 一致。 */
export const TASK_MAX_RETRIES = 3;

/** 失败自动重试次数选项（D-067）：0–3 次。 */
export const TASK_RETRY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '不重试' },
  { value: 1, label: '重试 1 次' },
  { value: 2, label: '重试 2 次' },
  { value: 3, label: '重试 3 次' },
];

/**
 * 重试状态文案（D-067）：有待执行的重试时展示时间与次数，
 * 否则仅在开启自动重试时展示次数上限，未开启返回 null。
 */
export function describeTaskRetry(task: {
  maxRetries: number;
  retryCount: number;
  retryAt: string | null;
}): string | null {
  if (task.retryAt) return `待自动重试：${formatTaskTime(task.retryAt)}（第 ${task.retryCount} 次）`;
  if (task.maxRetries > 0) return `失败自动重试 ${task.maxRetries} 次`;
  return null;
}

/** 前端表单基础校验（与后端规则一致：名称 1–50、指令 1–2000、cron 5 字段、模型覆盖 ≤ 128、重试 0–3 次）；合法返回 null。 */
export function validateTaskForm(input: {
  name: string;
  prompt: string;
  schedule: string;
  agentId: string;
  model?: string;
  maxRetries?: number;
}): string | null {
  const name = input.name.trim();
  if (!name) return '先给任务起个名字，写 1–50 个字。';
  if (name.length > 50) return '任务名称最多 50 个字。';
  const prompt = input.prompt.trim();
  if (!prompt) return '任务指令不能为空，写清要助手每次做什么。';
  if (prompt.length > 2000) return '任务指令最多 2000 个字。';
  const schedule = input.schedule.trim();
  if (!schedule) return '执行时间不能为空，例如 0 8 * * *（每天 8:00）。';
  if (schedule.split(/\s+/).length !== 5) return '执行时间要写 5 段 cron：分 时 日 月 周，例如 0 8 * * *。';
  if (!input.agentId) return '请选择一个助手来执行这个任务。';
  const model = (input.model ?? '').trim();
  if (model.length > 128) return '模型覆盖最多 128 个字。';
  if (/[\u0000-\u001f\u007f]/.test(model)) return '模型覆盖不能包含控制字符。';
  if (input.maxRetries !== undefined) {
    if (!Number.isInteger(input.maxRetries) || input.maxRetries < 0 || input.maxRetries > TASK_MAX_RETRIES) {
      return '失败自动重试要选 0–3 次。';
    }
  }
  return null;
}
