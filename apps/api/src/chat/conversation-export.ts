/**
 * 会话导出（REQ-20261231-gap-fill，D-062）：
 * 纯函数，无数据库与文件系统依赖——把单个会话（含历史工具调用回放）重建为 Markdown，
 * 以及把全部会话打包为文件列表（JSON 响应）。导出只含当前空间会话数据，不含模型 Key、MCP 令牌与系统提示词。
 */

export type ExportToolKind = 'read' | 'write';
export type ExportToolStatus = 'done' | 'failed' | 'denied' | 'timeout';

export interface ExportToolCallInput {
  id: string;
  name: string;
  kind: ExportToolKind;
  status: ExportToolStatus;
  arguments: string;
  summary: string;
}

export interface ExportMessageInput {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: Date;
  toolCalls: ExportToolCallInput[];
}

export interface ExportConversationInput {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  agent: { name: string; slug: string; emoji: string };
}

export interface ConversationExportFile {
  filename: string;
  markdown: string;
}

export interface AllConversationsExport {
  generatedAt: string;
  summary: { conversations: number; messages: number };
  files: { path: string; content: string; bytes: number }[];
}

const TOOL_STATUS_LABELS: Record<ExportToolStatus, string> = {
  done: '已完成',
  failed: '失败',
  denied: '已拒绝',
  timeout: '确认超时',
};

const TOOL_KIND_LABELS: Record<ExportToolKind, string> = {
  read: '只读',
  write: '写入',
};

const ARGUMENTS_PREVIEW_MAX = 500;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 按 Asia/Shanghai（UTC+8，无夏令时）格式化为 `YYYY-MM-DD HH:mm:ss`。 */
export function formatShanghaiTimestamp(at: Date): string {
  const shifted = new Date(at.getTime() + 8 * 60 * 60 * 1000);
  const date = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
  const time = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`;
  return `${date} ${time}`;
}

function collapseWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function truncateChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars - 1;
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
  return `${text.slice(0, end)}…`;
}

function safeFilenameBase(title: string, fallback: string): string {
  const cleaned = collapseWhitespace(title)
    .replace(/[\\/:*?"<>|#\n\r\t]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .trim();
  return cleaned || fallback;
}

function renderToolCall(toolCall: ExportToolCallInput): string[] {
  const lines: string[] = [];
  const statusLabel = TOOL_STATUS_LABELS[toolCall.status] ?? '已完成';
  const kindLabel = TOOL_KIND_LABELS[toolCall.kind] ?? '只读';
  const summary = collapseWhitespace(toolCall.summary) || '（无摘要）';
  lines.push(`- [${statusLabel}] ${toolCall.name}（${kindLabel}）：${summary}`);
  const args = collapseWhitespace(toolCall.arguments);
  if (args) lines.push(`  - 参数：${truncateChars(args, ARGUMENTS_PREVIEW_MAX)}`);
  return lines;
}

/** 单会话 Markdown：标题、助手、时间、逐条消息与历史工具调用回放（只读）。 */
export function buildConversationMarkdown(
  conversation: ExportConversationInput,
  messages: ExportMessageInput[],
): string {
  const lines: string[] = [];
  lines.push(`# ${collapseWhitespace(conversation.title) || '未命名会话'}`);
  lines.push('');
  lines.push(`- 助手：${conversation.agent.emoji} ${conversation.agent.name}（${conversation.agent.slug}）`);
  lines.push(`- 会话创建：${formatShanghaiTimestamp(conversation.createdAt)}`);
  lines.push(`- 最后更新：${formatShanghaiTimestamp(conversation.updatedAt)}`);
  lines.push(`- 消息数：${messages.length}`);
  if (messages.length === 0) {
    lines.push('', '---', '', '（暂无消息）');
    return `${lines.join('\n')}\n`;
  }
  for (const message of messages) {
    lines.push('', '---', '');
    const roleLabel = message.role === 'assistant' ? '助手' : '用户';
    lines.push(`## ${roleLabel} · ${formatShanghaiTimestamp(message.createdAt)}`);
    lines.push('');
    lines.push(message.content.trim() === '' ? '（空消息）' : message.content);
    if (message.role === 'assistant' && message.toolCalls.length > 0) {
      lines.push('', '### 工具调用', '');
      for (const toolCall of message.toolCalls) lines.push(...renderToolCall(toolCall));
    }
  }
  return `${lines.join('\n')}\n`;
}

export function buildConversationExport(input: {
  conversation: ExportConversationInput;
  messages: ExportMessageInput[];
  exportedAt: Date;
}): ConversationExportFile {
  const base = safeFilenameBase(input.conversation.title, 'conversation');
  return {
    filename: `${base}-${input.conversation.id.slice(0, 8)}.md`,
    markdown: buildConversationMarkdown(input.conversation, input.messages),
  };
}

/** 全部会话导出：每个会话一个 Markdown 文件，路径去重。 */
export function buildAllConversationsExport(input: {
  conversations: { conversation: ExportConversationInput; messages: ExportMessageInput[] }[];
  generatedAt: Date;
}): AllConversationsExport {
  const usedPaths = new Set<string>();
  const files: { path: string; content: string; bytes: number }[] = [];
  let messageCount = 0;
  for (const entry of input.conversations) {
    messageCount += entry.messages.length;
    const base = safeFilenameBase(entry.conversation.title, 'conversation');
    let filePath = `conversations/${base}-${entry.conversation.id.slice(0, 8)}.md`;
    if (usedPaths.has(filePath)) filePath = `conversations/${base}-${entry.conversation.id}.md`;
    usedPaths.add(filePath);
    const content = buildConversationMarkdown(entry.conversation, entry.messages);
    files.push({ path: filePath, content, bytes: Buffer.byteLength(content, 'utf8') });
  }
  return {
    generatedAt: input.generatedAt.toISOString(),
    summary: { conversations: input.conversations.length, messages: messageCount },
    files,
  };
}
