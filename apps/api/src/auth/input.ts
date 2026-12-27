export const USERNAME_MAX_LENGTH = 64;
export const LOGIN_PASSWORD_MAX_LENGTH = 128;
export const INITIAL_PASSWORD_MIN_LENGTH = 8;
export const INITIAL_PASSWORD_MAX_LENGTH = 128;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** 初始化管理员用户名：去首尾空白后 1–64 字符、无控制字符。合法返回去空白后的值，否则返回 null。 */
export function validateInitialUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > USERNAME_MAX_LENGTH) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/** 初始化管理员密码：8–128 字符且不得全空白。合法返回原值，否则返回 null。 */
export function validateInitialPassword(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length < INITIAL_PASSWORD_MIN_LENGTH || value.length > INITIAL_PASSWORD_MAX_LENGTH) return null;
  if (value.trim().length === 0) return null;
  return value;
}

/** 登录用户名：与初始化同一规则（去首尾空白后 1–64 字符、无控制字符）。 */
export function validateLoginUsername(value: unknown): string | null {
  return validateInitialUsername(value);
}

/** 登录密码：1–128 字符且非空（不在登录时强制初始化强度下限，避免泄露口令规则）。 */
export function validateLoginPassword(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length < 1 || value.length > LOGIN_PASSWORD_MAX_LENGTH) return null;
  return value;
}
