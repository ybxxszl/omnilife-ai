/**
 * 规范化 Origin/站点源为 URL.origin（小写 scheme/host、省略默认端口）。
 * 非 http(s)、带凭据或不可解析时返回 null。
 */
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Origin / CSRF 校验（D-016、D-018）：不比较 Host / X-Forwarded-Host，
 * 只与配置的外部站点源 APP_ORIGIN 比较，避免 Next 同源 rewrite 改写 Host 导致误杀。
 * 未携带 Origin 视为非浏览器请求放行（SameSite=Lax 兜底）；"null" 或不可解析视为不一致。
 */
export function isOriginAllowed(originHeader: string | undefined, appOrigin: string): boolean {
  if (originHeader === undefined) return true;
  const normalized = normalizeOrigin(originHeader);
  return normalized !== null && normalized === appOrigin;
}
