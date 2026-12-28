import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * 模型配置 API Key 加密（D-024）：AES-256-GCM，每条随机 12 字节 IV。
 * 存储格式：`v1:<ivB64>:<tagB64>:<cipherB64>`；明文不落库、不回显、不写日志。
 */

const VERSION = 'v1';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export class ApiKeyUnreadableError extends Error {
  constructor() {
    super('模型配置无法解密');
    this.name = 'ApiKeyUnreadableError';
  }
}

export function encryptApiKey(plain: string, masterKey: Buffer): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv, { authTagLength: TAG_LENGTH });
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptApiKey(payload: string, masterKey: Buffer): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new ApiKeyUnreadableError();
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH) throw new ApiKeyUnreadableError();
    const decipher = createDecipheriv('aes-256-gcm', masterKey, iv, { authTagLength: TAG_LENGTH });
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return plain;
  } catch (error) {
    if (error instanceof ApiKeyUnreadableError) throw error;
    // 认证标签校验失败、密文损坏或主密钥不匹配：统一按不可解密处理，不暴露底层错误
    throw new ApiKeyUnreadableError();
  }
}

/** 掩码：长度 ≥ 8 时显示 `••••` + 末 4 位，否则只显示 `••••`（避免短 Key 被完整回显）。 */
export function maskApiKey(apiKey: string): string {
  if (apiKey.length >= 8) return `••••${apiKey.slice(-4)}`;
  return '••••';
}
