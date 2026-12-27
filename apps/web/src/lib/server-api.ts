export const API_INTERNAL_URL = process.env.API_INTERNAL_URL || 'http://127.0.0.1:3001';

export interface CurrentUser {
  id: string;
  username: string;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
}

export interface Me {
  user: CurrentUser;
  workspace: WorkspaceInfo;
}

/** 会话态唯一来源：经 /api/auth/me 获取（服务端组件透传 Cookie）。 */
export async function fetchMe(cookieHeader: string | undefined): Promise<Me | null> {
  if (!cookieHeader) return null;
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/auth/me`, {
      headers: { cookie: cookieHeader },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as Me;
  } catch {
    return null;
  }
}

export function toCookieHeader(cookies: { name: string; value: string }[]): string | undefined {
  if (cookies.length === 0) return undefined;
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}
