import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/** 请求 ID 响应头（回写每个 HTTP 响应；日志中的 requestId 与之相同）。 */
export const REQUEST_ID_HEADER = 'X-Request-Id';

/** 入站请求 ID 允许格式：8–64 位字母、数字与 `._-`，避免把任意内容写进日志或响应头。 */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function isValidRequestId(value: string): boolean {
  return REQUEST_ID_PATTERN.test(value);
}

/** 解析入站 `X-Request-Id`：合法则沿用，缺失或非法则生成 UUID（v4）。 */
export function resolveRequestId(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (REQUEST_ID_PATTERN.test(trimmed)) return trimmed;
  }
  return randomUUID();
}

/** 在请求上下文中执行后续处理（含异步链），供日志读取当前请求 ID。 */
export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return storage.run({ requestId }, fn);
}

/** 当前异步上下文中的请求 ID；后台任务等非请求场景返回 null。 */
export function currentRequestId(): string | null {
  return storage.getStore()?.requestId ?? null;
}
