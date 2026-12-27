import { isIP } from 'node:net';

import { AppRequest } from '../types';

function normalizeIp(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('::ffff:') && isIP(trimmed.slice(7)) === 4) {
    return trimmed.slice(7);
  }
  return trimmed;
}

/**
 * 取来源 IP（D-019）：
 * - TRUST_PROXY=false（默认）：只取直连对端地址（经 web 同源 rewrite 时为 web 服务地址，单用户场景接受）。
 * - TRUST_PROXY=true：取 X-Forwarded-For 最右项（单层可信代理追加）；缺失、空或非法时回退直连地址。
 */
export function resolveClientIp(req: AppRequest, trustProxy: boolean): string {
  const direct = normalizeIp(req.socket?.remoteAddress ?? req.ip ?? 'unknown');
  if (!trustProxy) return direct;

  const header = req.headers['x-forwarded-for'];
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return direct;
  const parts = raw.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
  const rightmost = parts[parts.length - 1];
  if (!rightmost || isIP(rightmost) === 0) return direct;
  return normalizeIp(rightmost);
}
