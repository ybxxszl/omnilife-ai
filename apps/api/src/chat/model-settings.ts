/**
 * 模型服务配置（D-031 / D-053）：Base URL / API Key / 模型名统一来自 API 环境变量
 * （`MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME`，见 `apps/api/.env.example`）。
 * 三项全缺失或全空白视为未配置（返回 null）；任一非空则必须三项齐全且格式合法，否则抛
 * {@link ModelSettingsError}（由 config.ts 转为 ConfigError 使进程拒绝启动）。
 * 可选备用模型 `MODEL_FALLBACK_BASE_URL` / `MODEL_FALLBACK_API_KEY` / `MODEL_FALLBACK_NAME`：
 * 三项全空表示无备用；任一非空须三项齐全合法且已配置主模型；校验规则与主模型一致。
 * 错误信息只提变量名，不回显任何取值。
 */

export const BASE_URL_MAX_LENGTH = 2048;
export const API_KEY_MAX_LENGTH = 512;
export const MODEL_NAME_MAX_LENGTH = 128;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// API Key 不允许任何空白（含空格、制表、换行）
const WHITESPACE = /\s/;

export interface ModelEndpoint {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ModelSettings extends ModelEndpoint {
  /** 可选备用模型（D-053）：主模型在首段输出前或非流式失败时回退一次；null 表示未配置。 */
  fallback: ModelEndpoint | null;
}

export class ModelSettingsError extends Error {}

/** Base URL：http(s) 绝对地址，可带路径前缀；不含凭据、查询、hash；末尾斜杠归一化去除。 */
export function validateBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > BASE_URL_MAX_LENGTH) return null;
  if (CONTROL_CHARS.test(trimmed) || /\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

/** API Key：去首尾空白后 1–512 字符，不含控制字符与内部空白。 */
export function validateApiKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > API_KEY_MAX_LENGTH) return null;
  if (CONTROL_CHARS.test(trimmed) || WHITESPACE.test(trimmed)) return null;
  return trimmed;
}

/** 模型名：去首尾空白后 1–128 字符，无控制字符。 */
export function validateModelName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MODEL_NAME_MAX_LENGTH) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

interface EndpointEnvSpec {
  baseUrl: string;
  apiKey: string;
  model: string;
  togetherHint: string;
}

const PRIMARY_SPEC: EndpointEnvSpec = {
  baseUrl: 'MODEL_BASE_URL',
  apiKey: 'MODEL_API_KEY',
  model: 'MODEL_NAME',
  togetherHint: 'MODEL_BASE_URL、MODEL_API_KEY、MODEL_NAME 必须同时配置',
};

const FALLBACK_SPEC: EndpointEnvSpec = {
  baseUrl: 'MODEL_FALLBACK_BASE_URL',
  apiKey: 'MODEL_FALLBACK_API_KEY',
  model: 'MODEL_FALLBACK_NAME',
  togetherHint: 'MODEL_FALLBACK_BASE_URL、MODEL_FALLBACK_API_KEY、MODEL_FALLBACK_NAME 必须同时配置',
};

function parseEndpoint(env: NodeJS.ProcessEnv, spec: EndpointEnvSpec): { endpoint: ModelEndpoint | null; anyPresent: boolean } {
  const rawBaseUrl = env[spec.baseUrl] ?? '';
  const rawApiKey = env[spec.apiKey] ?? '';
  const rawModel = env[spec.model] ?? '';
  const present = [rawBaseUrl, rawApiKey, rawModel].map((value) => value.trim().length > 0);

  if (!present.some(Boolean)) return { endpoint: null, anyPresent: false };

  if (!present[0]) throw new ModelSettingsError(`${spec.baseUrl} 缺失：${spec.togetherHint}`);
  if (!present[1]) throw new ModelSettingsError(`${spec.apiKey} 缺失：${spec.togetherHint}`);
  if (!present[2]) throw new ModelSettingsError(`${spec.model} 缺失：${spec.togetherHint}`);

  const baseUrl = validateBaseUrl(rawBaseUrl);
  if (!baseUrl) {
    throw new ModelSettingsError(
      `${spec.baseUrl} 格式非法：须为 http(s) 绝对地址，可带路径前缀，不得含查询、hash 或凭据，长度不超过 2048`,
    );
  }
  const apiKey = validateApiKey(rawApiKey);
  if (!apiKey) {
    throw new ModelSettingsError(
      `${spec.apiKey} 格式非法：去首尾空白后须为 1–512 字符，不得含内部空白、控制字符或换行`,
    );
  }
  const model = validateModelName(rawModel);
  if (!model) {
    throw new ModelSettingsError(`${spec.model} 格式非法：去首尾空白后须为 1–128 字符，不得含控制字符`);
  }
  return { endpoint: { baseUrl, apiKey, model }, anyPresent: true };
}

/** 解析模型服务配置：主模型全空返回 null；备用模型全空为 null；部分缺失或格式非法抛 ModelSettingsError。 */
export function parseModelSettings(env: NodeJS.ProcessEnv): ModelSettings | null {
  const primary = parseEndpoint(env, PRIMARY_SPEC);
  const fallback = parseEndpoint(env, FALLBACK_SPEC);

  if (!primary.endpoint) {
    if (fallback.anyPresent) {
      throw new ModelSettingsError(
        'MODEL_FALLBACK_* 不能单独配置：需同时配置主模型 MODEL_BASE_URL、MODEL_API_KEY、MODEL_NAME',
      );
    }
    return null;
  }
  return { ...primary.endpoint, fallback: fallback.endpoint };
}
