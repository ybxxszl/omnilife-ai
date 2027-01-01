/**
 * 5 字段 cron 解析与下次执行时间计算（D-063，REQ-20270101-scheduled-tasks）：
 * - 字段顺序：分 时 日 月 周；周 0–7（0 与 7 均为周日）；
 * - 语法：`*`、`* / n`、`a`、`a-b`、`a-b/n`、`a/n` 与逗号列表；不支持名称（MON 等）与 `L/W/#/?`；
 * - 日与周同时限定时按「或」匹配（标准 cron 语义），仅限其一时按该字段匹配；
 * - 时区仅支持 `Asia/Shanghai`（固定 UTC+8，无夏令时）与 `UTC`；
 * - 不引入第三方依赖。
 */

export const SUPPORTED_TIMEZONES = ['Asia/Shanghai', 'UTC'] as const;
export type SupportedTimezone = (typeof SUPPORTED_TIMEZONES)[number];

export const CRON_SCHEDULE_MAX_LENGTH = 120;
/** 最多向后搜索 8 年：覆盖闰年 2 月 29 日（如 2096→2104 的世纪间隔）。 */
const MAX_SEARCH_DAYS = 366 * 8;
const MINUTE_MS = 60_000;

export interface ParsedCron {
  minutes: number[];
  hours: number[];
  dom: Set<number>;
  domRestricted: boolean;
  months: Set<number>;
  dow: Set<number>;
  dowRestricted: boolean;
}

interface FieldSpec {
  min: number;
  max: number;
  map?: (value: number) => number;
}

const FIELD_SPECS: FieldSpec[] = [
  { min: 0, max: 59 }, // 分
  { min: 0, max: 23 }, // 时
  { min: 1, max: 31 }, // 日
  { min: 1, max: 12 }, // 月
  { min: 0, max: 7, map: (value) => (value === 7 ? 0 : value) }, // 周
];

const PART_PATTERN = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/;

function parseField(raw: string, spec: FieldSpec): { values: Set<number>; restricted: boolean } | null {
  const restricted = raw !== '*';
  const values = new Set<number>();
  for (const part of raw.split(',')) {
    const match = PART_PATTERN.exec(part);
    if (!match) return null;
    const [, startToken, endToken, stepToken] = match;
    const hasRange = endToken !== undefined;
    const hasStep = stepToken !== undefined;
    if (startToken === '*') {
      // 仅 `*` 与 `* / n` 合法
      if (hasRange) return null;
      const step = hasStep ? Number(stepToken) : 1;
      if (!Number.isInteger(step) || step < 1) return null;
      for (let value = spec.min; value <= spec.max; value += step) {
        values.add(spec.map ? spec.map(value) : value);
      }
      continue;
    }
    const start = Number(startToken);
    if (!Number.isInteger(start) || start < spec.min || start > spec.max) return null;
    let end: number;
    if (hasRange) {
      end = Number(endToken);
      if (!Number.isInteger(end) || end < spec.min || end > spec.max || end < start) return null;
    } else if (hasStep) {
      // `a/n` 表示从 a 到字段上限按步长 n
      end = spec.max;
    } else {
      end = start;
    }
    const step = hasStep ? Number(stepToken) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    for (let value = start; value <= end; value += step) {
      values.add(spec.map ? spec.map(value) : value);
    }
  }
  if (values.size === 0) return null;
  return { values, restricted };
}

/** 解析 5 字段 cron；非法返回 null。 */
export function parseCronSchedule(schedule: string): ParsedCron | null {
  const tokens = schedule.trim().split(/\s+/);
  if (tokens.length !== 5) return null;
  const parsed: Array<{ values: Set<number>; restricted: boolean }> = [];
  for (let index = 0; index < 5; index += 1) {
    const field = parseField(tokens[index], FIELD_SPECS[index]);
    if (!field) return null;
    parsed.push(field);
  }
  return {
    minutes: [...parsed[0].values].sort((a, b) => a - b),
    hours: [...parsed[1].values].sort((a, b) => a - b),
    dom: parsed[2].values,
    domRestricted: parsed[2].restricted,
    months: parsed[3].values,
    dow: parsed[4].values,
    dowRestricted: parsed[4].restricted,
  };
}

/** 校验并规范化 cron 表达式（去首尾空白、连续空白折叠为单空格）；非法返回 null。 */
export function validateCronSchedule(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > CRON_SCHEDULE_MAX_LENGTH) return null;
  const normalized = trimmed.split(/\s+/).join(' ');
  return parseCronSchedule(normalized) ? normalized : null;
}

/** 校验时区：仅支持 `Asia/Shanghai` 与 `UTC`。 */
export function validateTimezone(value: unknown): SupportedTimezone | null {
  return typeof value === 'string' && (SUPPORTED_TIMEZONES as readonly string[]).includes(value)
    ? (value as SupportedTimezone)
    : null;
}

function timezoneOffsetMs(timezone: SupportedTimezone): number {
  return timezone === 'UTC' ? 0 : 8 * 60 * MINUTE_MS;
}

function dayMatches(parsed: ParsedCron, year: number, month: number, day: number): boolean {
  if (!parsed.months.has(month)) return false;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (parsed.domRestricted && parsed.dowRestricted) {
    return parsed.dom.has(day) || parsed.dow.has(weekday);
  }
  if (parsed.domRestricted) return parsed.dom.has(day);
  if (parsed.dowRestricted) return parsed.dow.has(weekday);
  return true;
}

/**
 * 计算严格晚于 `after` 的下一次执行时间（按分钟边界）；非法表达式或 8 年内无匹配返回 null。
 * 时区按固定偏移处理（Asia/Shanghai = UTC+8，UTC = UTC+0），本地时间字段用 UTC 方法读取。
 */
export function computeNextRunAt(schedule: string, timezone: SupportedTimezone, after: Date): Date | null {
  const parsed = parseCronSchedule(schedule);
  if (!parsed) return null;
  const offsetMs = timezoneOffsetMs(timezone);
  // 候选从 after 所在分钟的下一分钟开始（严格晚于 after）
  const startLocalMs = Math.floor((after.getTime() + offsetMs) / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  const startLocal = new Date(startLocalMs);
  const startYear = startLocal.getUTCFullYear();
  const startMonth = startLocal.getUTCMonth() + 1;
  const startDay = startLocal.getUTCDate();

  for (let offset = 0; offset < MAX_SEARCH_DAYS; offset += 1) {
    const dayDate = new Date(Date.UTC(startYear, startMonth - 1, startDay + offset));
    const year = dayDate.getUTCFullYear();
    const month = dayDate.getUTCMonth() + 1;
    const day = dayDate.getUTCDate();
    if (!dayMatches(parsed, year, month, day)) continue;
    for (const hour of parsed.hours) {
      for (const minute of parsed.minutes) {
        const candidateLocalMs = Date.UTC(year, month - 1, day, hour, minute);
        if (candidateLocalMs < startLocalMs) continue;
        return new Date(candidateLocalMs - offsetMs);
      }
    }
  }
  return null;
}
