export interface AppConfig {
  databaseUrl: string;
  appOrigin: string;
  apiPort: number;
  cookieSecure: boolean;
  trustProxy: boolean;
  loginRateLimitMax: number;
  loginRateLimitWindowSec: number;
  /** 模型配置 API Key 加密主密钥（AES-256-GCM，base64 编码的 32 字节，D-024）。 */
  modelKeyEncryptionKey: Buffer;
  adminUsername?: string;
  adminPassword?: string;
}

export class ConfigError extends Error {}

const DEFAULT_API_PORT = '3001';
const DEFAULT_COOKIE_SECURE = 'true';
const DEFAULT_TRUST_PROXY = 'false';
const DEFAULT_LOGIN_RATE_LIMIT_MAX = '10';
const DEFAULT_LOGIN_RATE_LIMIT_WINDOW_SEC = '900';

function parseBoolean(name: string, raw: string): boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ConfigError(`${name} 仅接受 true 或 false`);
}

function parsePositiveInt(name: string, raw: string, max?: number): number {
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError(`${name} 必须为正整数`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || (max !== undefined && value > max)) {
    throw new ConfigError(
      max === undefined ? `${name} 必须为正整数` : `${name} 必须为 1–${max} 的正整数`,
    );
  }
  return value;
}

/**
 * 解析并校验外部站点源：只允许 http(s)://host[:port]，不接受路径（仅 "/" 可接受）、查询或 hash。
 * 返回 URL.origin 规范化结果。
 */
export function parseAppOrigin(raw: string): string {
  if (!raw) {
    throw new ConfigError('APP_ORIGIN 缺失：必须配置为外部访问 Web 的站点源（如 http://localhost:3000）');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError('APP_ORIGIN 必须为合法的 http(s) 源（不含路径、查询或 hash）');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('APP_ORIGIN 必须为合法的 http(s) 源（不含路径、查询或 hash）');
  }
  if (url.username || url.password || (url.pathname !== '' && url.pathname !== '/') || url.search || url.hash) {
    throw new ConfigError('APP_ORIGIN 必须为合法的 http(s) 源（不含路径、查询或 hash）');
  }
  return url.origin;
}

const MODEL_KEY_BYTES = 32;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/** 解析模型配置加密主密钥：必填，base64 编码的 32 字节（D-024）；错误信息只提变量名，不回显取值。 */
export function parseModelKeyEncryptionKey(raw: string | undefined): Buffer {
  if (!raw) {
    throw new ConfigError(
      'MODEL_KEY_ENCRYPTION_KEY 缺失：必须配置为 base64 编码的 32 字节密钥（可用 openssl rand -base64 32 生成）',
    );
  }
  const value = raw.trim();
  if (!BASE64_PATTERN.test(value)) {
    throw new ConfigError('MODEL_KEY_ENCRYPTION_KEY 必须为 base64 编码的 32 字节密钥');
  }
  const key = Buffer.from(value, 'base64');
  if (key.length !== MODEL_KEY_BYTES) {
    throw new ConfigError('MODEL_KEY_ENCRYPTION_KEY 必须为 base64 编码的 32 字节密钥');
  }
  return key;
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl || !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new ConfigError('DATABASE_URL 缺失或格式非法（需要 postgresql:// 连接串）');
  }

  const appOrigin = parseAppOrigin(env.APP_ORIGIN ?? '');

  return {
    databaseUrl,
    appOrigin,
    apiPort: parsePositiveInt('API_PORT', env.API_PORT ?? DEFAULT_API_PORT, 65535),
    cookieSecure: parseBoolean('COOKIE_SECURE', env.COOKIE_SECURE ?? DEFAULT_COOKIE_SECURE),
    trustProxy: parseBoolean('TRUST_PROXY', env.TRUST_PROXY ?? DEFAULT_TRUST_PROXY),
    loginRateLimitMax: parsePositiveInt('LOGIN_RATE_LIMIT_MAX', env.LOGIN_RATE_LIMIT_MAX ?? DEFAULT_LOGIN_RATE_LIMIT_MAX),
    loginRateLimitWindowSec: parsePositiveInt(
      'LOGIN_RATE_LIMIT_WINDOW_SEC',
      env.LOGIN_RATE_LIMIT_WINDOW_SEC ?? DEFAULT_LOGIN_RATE_LIMIT_WINDOW_SEC,
    ),
    modelKeyEncryptionKey: parseModelKeyEncryptionKey(env.MODEL_KEY_ENCRYPTION_KEY),
    adminUsername: env.ADMIN_USERNAME,
    adminPassword: env.ADMIN_PASSWORD,
  };
}

export const SESSION_COOKIE_NAME = 'omnilife_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const SESSION_RENEWAL_THROTTLE_MS = 5 * 60 * 1000;
export const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;
