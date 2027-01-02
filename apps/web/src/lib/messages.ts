/**
 * 登录与对话界面的用户错误文案（错误与降级矩阵「文案唯一」）。
 * 管理界面另有 memory-client.ts 的 MEMORY_ERROR_TEXT；网络与兜底口径保持一致。
 */

export const NETWORK_ERROR_TEXT = '网络连不上，稍后再试一次。';
export const GENERIC_ERROR_TEXT = '这次操作没成功，稍后再试一次。';

/** 错误码 → 用户文案（对话与登录共用；登录的 VALIDATION_ERROR 见 LOGIN_ERROR_TEXT）。 */
export const ERROR_TEXT: Record<string, string> = {
  INVALID_CREDENTIALS: '用户名或密码不对，再检查一下？',
  UNAUTHENTICATED: '登录已失效，请重新登录。',
  FORBIDDEN_ORIGIN: '页面来源校验没通过，刷新页面再试一次。',
  VALIDATION_ERROR: '这条消息发不出去：需要 1–8000 个字，且不能包含特殊控制字符。',
  MODEL_NOT_CONFIGURED: '模型服务尚未配置：按帮助文档配好三项配置并重启 API，就能开始对话了。',
  GENERATION_IN_PROGRESS: '这个会话还在回复上一条，等它说完再发。',
  NOT_FOUND: '这个会话找不到了，可能已经被删掉了。',
};

/** 登录表单对同一错误码的专用文案。 */
export const LOGIN_ERROR_TEXT: Record<string, string> = {
  INVALID_CREDENTIALS: ERROR_TEXT.INVALID_CREDENTIALS,
  VALIDATION_ERROR: '请输入用户名和密码。',
  FORBIDDEN_ORIGIN: ERROR_TEXT.FORBIDDEN_ORIGIN,
};

export const MODEL_UNCONFIGURED_HINT = ERROR_TEXT.MODEL_NOT_CONFIGURED;

/** 取错误码对应文案；未知错误码回退到操作相关的兜底文案。 */
export function errorText(code: string | null | undefined, fallback: string = GENERIC_ERROR_TEXT): string {
  return (code && ERROR_TEXT[code]) || fallback;
}

/** 登录试错过多：按 Retry-After（秒）换算分钟，缺失或非法时按 1 分钟。 */
export function tooManyAttemptsText(retryAfterSeconds: number | null | undefined): string {
  const seconds =
    typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? retryAfterSeconds
      : 0;
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `密码试错次数有点多，约 ${minutes} 分钟后再试吧。`;
}
