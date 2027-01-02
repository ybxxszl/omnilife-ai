/**
 * 界面用户错误文案的唯一来源（错误与降级矩阵「文案唯一」）：
 * 登录与对话错误码、记忆与平台管理错误映射、网络/服务不可用/兜底文案、模型未配置引导文案。
 */

export const NETWORK_ERROR_TEXT = '网络连不上，稍后再试一次。';
export const GENERIC_ERROR_TEXT = '这次操作没成功，稍后再试一次。';
export const UNKNOWN_ACTION_ERROR_TEXT = GENERIC_ERROR_TEXT;
export const SERVICE_UNAVAILABLE_TEXT = '服务暂时不可用，你的登录还在。稍等几秒再试一次。';
/** 整页故障页（ServiceUnavailable）文案：更轻、更直接，不用解释性表达（D-035 的文案层延续）。 */
export const SERVICE_DOWN_TEXT = '后端暂时没响应，你的登录还在。稍等几秒再试一次。';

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

/** 记忆管理与平台管理界面的错误码映射（D-056、D-061）。 */
export const MEMORY_ERROR_TEXT: Record<string, string> = {
  VALIDATION_ERROR: '这些内容没填对：检查一下必填项和长度限制，再试一次。',
  NOT_FOUND: '这条内容找不到了，可能已经被删掉了。',
  UNAUTHENTICATED: '登录已失效，请重新登录。',
  FORBIDDEN_ORIGIN: '页面来源校验没通过，刷新页面再试一次。',
  UPSTREAM_ERROR: '外部服务调用失败：检查一下服务地址和网络，或者稍后再试。',
};

export const MODEL_UNCONFIGURED_HINT = ERROR_TEXT.MODEL_NOT_CONFIGURED;

/** 模型未配置引导卡片（错误矩阵「引导卡片」；自托管者即部署者，保留可执行细节）。 */
export const MODEL_GUIDE_TITLE = '模型服务还没接上';
export const MODEL_GUIDE_STEPS = [
  '在 apps/api/.env（Docker Compose 用根目录 .env）填好 MODEL_BASE_URL、MODEL_API_KEY、MODEL_NAME 三项。',
  '重启 API 后刷新本页，就能开始对话了。',
] as const;
export const MODEL_GUIDE_PRIVACY = '发消息时会把会话历史、助手人格和相关记忆片段发给模型服务。';
export const HELP_DOC_URL = 'https://github.com/ybxxszl/omnilife-ai/blob/main/HELP.md';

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
