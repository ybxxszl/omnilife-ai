import { currentRequestId } from './request-context';

export type LogLevel = 'info' | 'warn' | 'error';
export type LogFieldValue = string | number | boolean | null | undefined;
export type LogFields = Record<string, LogFieldValue>;

export interface LogRecord {
  time: string;
  level: LogLevel;
  event: string;
  requestId?: string;
  message?: string;
  [key: string]: unknown;
}

/**
 * 结构化日志（单行 JSON，输出到 stdout/stderr，不引入第三方依赖、不上传）：
 * 字段只允许标量（字符串/数字/布尔/null），调用方不得传入请求体、Cookie、密钥、消息正文或上游原始响应；
 * 请求上下文内自动附带 requestId，后台任务等无请求上下文时省略该字段。
 */
export function buildLogRecord(
  level: LogLevel,
  event: string,
  fields: LogFields = {},
  requestId: string | null = currentRequestId(),
): LogRecord {
  const record: LogRecord = { time: new Date().toISOString(), level, event };
  if (requestId) record.requestId = requestId;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    record[key] = value;
  }
  return record;
}

function write(level: LogLevel, event: string, fields: LogFields): void {
  const line = JSON.stringify(buildLogRecord(level, event, fields));
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export function logError(event: string, fields: LogFields = {}): void {
  write('error', event, fields);
}

export function logWarn(event: string, fields: LogFields = {}): void {
  write('warn', event, fields);
}

export function logInfo(event: string, fields: LogFields = {}): void {
  write('info', event, fields);
}
