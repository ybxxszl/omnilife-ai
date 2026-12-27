import { SESSION_COOKIE_NAME } from '../config';

export interface SessionCookieOptions {
  secure: boolean;
  maxAgeSec: number;
}

/** 会话 Cookie（D-013）：HttpOnly、SameSite=Lax、Path=/、Max-Age；Secure 由 COOKIE_SECURE 控制；不设 Domain。 */
export function serializeSessionCookie(token: string, options: SessionCookieOptions): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${options.maxAgeSec}`,
  ];
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

/** 清除 Cookie：与签发同名同属性（Path/HttpOnly/SameSite/Secure），Max-Age=0。 */
export function serializeClearSessionCookie(options: { secure: boolean }): string {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    const value = part.slice(index + 1).trim();
    return value.length > 0 ? value : null;
  }
  return null;
}
