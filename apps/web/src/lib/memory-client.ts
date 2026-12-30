import {
  MEMORY_ERROR_TEXT,
  NETWORK_ERROR_TEXT,
  SERVICE_UNAVAILABLE_TEXT,
  UNKNOWN_ACTION_ERROR_TEXT,
} from './memory-types';

export class MemoryRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'MemoryRequestError';
  }
}

export function redirectToLogin(): void {
  if (typeof window === 'undefined') return;
  const target = `${window.location.pathname}${window.location.search}`;
  window.location.assign(`/login?redirect=${encodeURIComponent(target)}`);
}

/** 记忆管理界面的统一请求入口：401 跳登录，其余按错误码映射为用户文案。 */
export async function memoryRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  if (init.body !== undefined && headers['Content-Type'] === undefined) {
    headers['Content-Type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...init,
      headers,
    });
  } catch {
    throw new MemoryRequestError(0, null, NETWORK_ERROR_TEXT);
  }
  if (res.status === 401) {
    redirectToLogin();
    throw new MemoryRequestError(401, 'UNAUTHENTICATED', MEMORY_ERROR_TEXT.UNAUTHENTICATED);
  }
  if (res.status === 204) return undefined as T;
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const code =
      typeof (data as { code?: unknown } | null)?.code === 'string'
        ? ((data as { code: string }).code)
        : null;
    const message =
      (code ? MEMORY_ERROR_TEXT[code] : undefined) ??
      (res.status >= 500 ? SERVICE_UNAVAILABLE_TEXT : UNKNOWN_ACTION_ERROR_TEXT);
    throw new MemoryRequestError(res.status, code, message);
  }
  return data as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof MemoryRequestError) return error.message;
  return UNKNOWN_ACTION_ERROR_TEXT;
}
