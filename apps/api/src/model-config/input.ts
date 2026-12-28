/**
 * 域二输入校验（REQ-20261228-chat-hub「校验与边界」）：
 * 合法返回规范化后的值，非法返回 null，由调用方统一映射为 400 VALIDATION_ERROR（不回显提交值）。
 */

export const BASE_URL_MAX_LENGTH = 2048;
export const API_KEY_MAX_LENGTH = 512;
export const MODEL_NAME_MAX_LENGTH = 128;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// API Key 不允许任何空白（含空格、制表、换行）
const WHITESPACE = /\s/;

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
