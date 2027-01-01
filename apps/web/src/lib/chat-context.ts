/**
 * 上下文提示（REQ-20270101-context-summary，D-064）：
 * 服务端在历史被字符预算裁剪时返回 `context`，这里负责校验与生成用户文案。
 */

export interface ContextNotice {
  /** 因历史预算未带入本轮上下文的最早消息条数（大于 0）。 */
  trimmedMessages: number;
  /** 较早消息是否已压缩为摘要带入上下文。 */
  summarized: boolean;
}

/** 解析服务端上下文提示字段：结构不合法时返回 null，界面不展示提示。 */
export function parseContextNotice(value: unknown): ContextNotice | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as { trimmedMessages?: unknown; summarized?: unknown };
  if (
    typeof raw.trimmedMessages !== 'number' ||
    !Number.isInteger(raw.trimmedMessages) ||
    raw.trimmedMessages <= 0
  ) {
    return null;
  }
  if (typeof raw.summarized !== 'boolean') return null;
  return { trimmedMessages: raw.trimmedMessages, summarized: raw.summarized };
}

/** 上下文超限提示文案：有摘要与无摘要两种口径，不展示内部配置与预算数值。 */
export function describeContextNotice(notice: ContextNotice): string {
  const count = notice.trimmedMessages;
  return notice.summarized
    ? `这段对话有点长了，较早的 ${count} 条消息已压缩为摘要带入上下文。`
    : `这段对话有点长了，较早的 ${count} 条消息没有带入上下文。`;
}
