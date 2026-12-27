import { createHash, randomBytes } from 'node:crypto';

/** 生成会话令牌：≥256bit 随机（D-013），base64url 编码，仅出现在 Cookie 中。 */
export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** 数据库只保存令牌的 SHA-256 十六进制哈希（D-013），不落明文。 */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
