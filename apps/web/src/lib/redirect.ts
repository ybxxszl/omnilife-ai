/**
 * 登录后回跳目标校验（REQ-20261227-account-workspace 场景 13）：
 * 仅接受站内相对路径；拒绝 `//`、`/\`、反斜杠、控制字符与解析后跨源的地址；不合法时回退 `/`。
 */
export function sanitizeRedirect(raw: string | null | undefined, appOrigin: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return '/';
  // 控制字符与反斜杠（浏览器会把 `/\evil` 归一化为 `//evil`）
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';

  let base: URL;
  try {
    base = new URL(appOrigin);
  } catch {
    return '/';
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') return '/';

  try {
    const parsed = new URL(raw, base);
    if (parsed.origin !== base.origin) return '/';
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return '/';
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
}
