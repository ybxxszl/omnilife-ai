/**
 * 定时任务与站内收件箱输入校验（D-063，REQ-20270101-scheduled-tasks；D-067，REQ-20270101-task-exec-adv；
 * D-068，REQ-20270101-inbox-filter）：
 * 合法返回规范化后的值，非法返回 null，由调用方统一映射为 400 VALIDATION_ERROR。
 */

import { validateModelName } from '../chat/model-settings';

export const TASK_NAME_MAX = 50;
export const TASK_PROMPT_MAX = 2000;
export const TASK_RUNS_DEFAULT_LIMIT = 20;
export const TASK_RUNS_MAX_LIMIT = 100;
export const INBOX_DEFAULT_LIMIT = 20;
export const INBOX_MAX_LIMIT = 100;
export const INBOX_QUERY_MAX = 100;
export const INBOX_CURSOR_MAX = 100;
export const INBOX_TASK_FILTER_MAX = 100;
export const INBOX_TIME_PARAM_MAX = 40;
export const INBOX_BULK_MAX = 100;
export const INBOX_EXPORT_MAX = 2000;
export const TASK_MAX_RETRIES = 3;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// 任务指令允许换行、制表与回车，其余控制字符拒绝
const FORBIDDEN_TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** 任务名称：去首尾空白后 1–50 字符，无控制字符。 */
export function validateTaskName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > TASK_NAME_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/** 任务指令：去首尾空白后 1–2000 字符，允许换行与制表，拒绝 NUL 等控制字符。 */
export function validateTaskPrompt(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > TASK_PROMPT_MAX) return null;
  if (FORBIDDEN_TEXT_CONTROL.test(trimmed)) return null;
  return trimmed;
}

/** 投递方式：仅 `none` 或 `inbox`。 */
export function validateTaskDelivery(value: unknown): 'none' | 'inbox' | null {
  return value === 'none' || value === 'inbox' ? value : null;
}

/** 启用开关：必须为布尔值。 */
export function validateTaskEnabled(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** 分页条数：正整数，1–max；未提供返回默认值；非法返回 null。 */
export function parseLimitParam(value: unknown, defaultValue: number, max: number): number | null {
  if (value === undefined) return defaultValue;
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) return null;
  return parsed;
}

/** 布尔查询参数：接受 `true`/`false` 字符串或布尔值；未提供返回 undefined；非法返回 null。 */
export function parseBooleanParam(value: unknown): boolean | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

/**
 * 收件箱搜索关键词（D-065）：未提供或仅空白返回 undefined（不筛选）；去首尾空白后 1–100 字符且无控制字符；
 * 非法返回 null，由调用方映射为 400 VALIDATION_ERROR。
 */
export function parseInboxQueryParam(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > INBOX_QUERY_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/**
 * 收件箱分页游标（D-065，上一页最后一条的 id）：未提供返回 undefined；
 * 非字符串、空串、超过 100 字符或含控制字符返回 null；是否属于当前空间由服务层校验。
 */
export function parseInboxCursorParam(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > INBOX_CURSOR_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/**
 * 收件箱按任务筛选（D-066）：未提供返回 undefined；`none` 表示来自已删除的任务（taskId 为空）；
 * 其余为非空且 ≤ 100 字符、无控制字符的任务 id；非法返回 null，由调用方映射为 400 VALIDATION_ERROR。
 */
export function parseInboxTaskFilterParam(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > INBOX_TASK_FILTER_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

// 收件箱时间范围参数（D-068）：仅接受带时区（Z 或 ±HH:MM）的 ISO 8601 时间，秒与毫秒可选
const ISO_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

function isValidIsoDateTime(value: string): boolean {
  const match = ISO_DATETIME.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const offset = match[8];
  if (month < 1 || month > 12) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (offset !== 'Z') {
    const offsetHour = Number(offset.slice(1, 3));
    const offsetMinute = Number(offset.slice(4, 6));
    if (offsetHour > 14 || offsetMinute > 59 || (offsetHour === 14 && offsetMinute > 0)) return false;
  }
  return Number.isFinite(Date.parse(value));
}

/**
 * 收件箱时间范围参数（D-068，`from`/`to`）：未提供或仅空白返回 undefined（不筛选）；
 * 须为带时区的 ISO 8601 时间（≤ 40 字符、无控制字符、日期时间真实存在）；非法返回 null。
 */
export function parseInboxTimeParam(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > INBOX_TIME_PARAM_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return isValidIsoDateTime(trimmed) ? trimmed : null;
}

/**
 * 收件箱批量删除的 id 列表（D-066）：必须是 1–100 个去首尾空白后非空、≤ 100 字符且无控制字符的字符串；
 * 去重后返回；非数组、空数组、超过上限或任一非法返回 null。
 */
export function parseInboxBulkIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length < 1 || value.length > INBOX_BULK_MAX) return null;
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > INBOX_CURSOR_MAX) return null;
    if (CONTROL_CHARS.test(trimmed)) return null;
    seen.add(trimmed);
  }
  return Array.from(seen);
}

export type TaskModelParse = { ok: true; value: string | null } | { ok: false };

/**
 * 任务级模型覆盖（D-067）：`null` 或仅空白表示清除覆盖；字符串须为合法模型名（去空白 1–128 字符、无控制字符）；
 * 其他类型或非法模型名返回 `{ ok: false }`，由调用方映射为 400 VALIDATION_ERROR。
 */
export function parseTaskModel(value: unknown): TaskModelParse {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  const valid = validateModelName(trimmed);
  return valid === null ? { ok: false } : { ok: true, value: valid };
}

/** 失败自动重试次数上限（D-067）：未提供返回 undefined；整数 0–3 合法；其余返回 null。 */
export function parseTaskMaxRetries(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > TASK_MAX_RETRIES) return null;
  return value;
}
