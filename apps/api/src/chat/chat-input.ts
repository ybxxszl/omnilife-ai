/**
 * 域二会话与消息校验（REQ-20261228-chat-hub「校验与边界」、D-026）：
 * 合法返回规范化后的值，非法返回 null，由调用方统一映射为 400 VALIDATION_ERROR。
 */

export const DEFAULT_CONVERSATION_TITLE = '新会话';
export const TITLE_AUTO_LENGTH = 20;
export const TITLE_MAX_LENGTH = 100;
export const MESSAGE_MAX_LENGTH = 8000;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// 消息正文保留换行、制表与回车，其余控制字符拒绝
const FORBIDDEN_MESSAGE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** 会话标题：去首尾空白后 1–100 字符，无控制字符。 */
export function validateConversationTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > TITLE_MAX_LENGTH) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/** 消息内容：去首尾空白后 1–8000 字符，禁 NUL 等控制字符（保留换行、制表、回车）。 */
export function validateMessageContent(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MESSAGE_MAX_LENGTH) return null;
  if (FORBIDDEN_MESSAGE_CONTROL.test(trimmed)) return null;
  return trimmed;
}

/** 助手 ID（REQ-20261230-agent-persona）：去首尾空白后 1–100 字符，无控制字符；不校验 UUID 形态，由归属查询判定存在性。 */
export function validateAgentId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 100) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/** 首条用户消息自动标题（D-026）：按字符（Unicode 码点）取去空白后前 20 个字符。 */
export function deriveConversationTitle(content: string): string {
  return Array.from(content.trim()).slice(0, TITLE_AUTO_LENGTH).join('');
}

/** 对话内「记住」指令（D-069）：内容去首尾空白后 1–500 字符。 */
export const REMEMBER_COMMAND_MAX = 500;
// 记住指令内容允许换行、制表与回车，其余控制字符拒绝
const FORBIDDEN_REMEMBER_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const REMEMBER_COMMAND = /^(?:记住|\/记住)[：:，, \t]+([\s\S]*)$/;

/**
 * 解析对话内显式「记住」指令（D-069）：`记住` 或 `/记住` 后接 `：`/`:`/`，`/`,`/空白，
 * 内容去首尾空白后 1–500 字符、允许换行与制表、拒绝其他控制字符；不匹配返回 null（按普通消息处理）。
 */
export function parseRememberCommand(content: string): string | null {
  const match = REMEMBER_COMMAND.exec(content.trim());
  if (!match) return null;
  const remembered = match[1].trim();
  if (remembered.length < 1 || remembered.length > REMEMBER_COMMAND_MAX) return null;
  if (FORBIDDEN_REMEMBER_CONTROL.test(remembered)) return null;
  return remembered;
}
