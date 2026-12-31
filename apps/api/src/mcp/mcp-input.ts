/**
 * MCP 外部工具输入校验、工具命名与协议解析（REQ-20261231-mcp，D-060）：
 * 纯函数，无数据库与网络依赖；合法返回规范化后的值，非法返回 null，由调用方统一映射为 400 VALIDATION_ERROR。
 * 令牌只写不读：校验后仅存库，不进入任何返回值、日志或工具结果。
 */

export const MCP_SERVER_NAME_MAX = 24;
export const MCP_URL_MAX = 500;
export const MCP_TOKEN_MAX = 2000;
export const MCP_TOOL_NAME_MAX = 64;
export const MCP_TOOL_REMOTE_NAME_MAX = 200;
export const MCP_DESCRIPTION_MAX = 300;
export const MCP_INPUT_SCHEMA_MAX_CHARS = 20000;
export const MCP_TOOLS_PER_SERVER_MAX = 100;
export const MCP_TOOLS_LIST_PAGES_MAX = 5;
export const MCP_RESPONSE_MAX_CHARS = 1_000_000;
export const MCP_TOOLS_CACHE_TTL_MS = 60_000;
export const MCP_PROTOCOL_VERSION = '2025-03-26';

const SERVER_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface McpServerCreateInput {
  name: string;
  url: string;
  token: string | null;
  enabled: boolean;
}

export interface McpServerPatchInput {
  name?: string;
  url?: string;
  /** undefined 保持；null 清除；字符串设置。 */
  token?: string | null;
  enabled?: boolean;
}

const PATCH_FIELDS = new Set(['name', 'url', 'token', 'enabled']);

/** MCP 服务名（空间内唯一，用作工具名前缀）：1–24 字符，小写字母开头，仅小写字母、数字、下划线与连字符。 */
export function validateMcpServerName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MCP_SERVER_NAME_MAX) return null;
  if (!SERVER_NAME_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/**
 * MCP 服务 URL：仅 http/https，1–500 字符，不接受内嵌用户名/密码与 hash；
 * 允许路径与查询串（查询串不写入日志与错误信息）。
 */
export function validateMcpServerUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MCP_URL_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.hash) return null;
  if (!url.hostname) return null;
  return trimmed;
}

/** 可选令牌：去首尾空白后 1–2000 字符，无控制字符（含换行）；空串非法。 */
export function validateMcpToken(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MCP_TOKEN_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

export function validateMcpEnabled(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** 创建请求体：name、url 必填；token 可选（null 或省略视为未设置）；enabled 可选默认 true；拒绝未知字段。 */
export function validateMcpServerCreate(body: unknown): McpServerCreateInput | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!PATCH_FIELDS.has(key)) return null;
  }
  const name = validateMcpServerName(record.name);
  if (!name) return null;
  const url = validateMcpServerUrl(record.url);
  if (!url) return null;
  let token: string | null = null;
  if (record.token !== undefined && record.token !== null) {
    const parsed = validateMcpToken(record.token);
    if (!parsed) return null;
    token = parsed;
  }
  let enabled = true;
  if (record.enabled !== undefined) {
    const parsed = validateMcpEnabled(record.enabled);
    if (parsed === null) return null;
    enabled = parsed;
  }
  return { name, url, token, enabled };
}

/** 更新请求体：仅 name/url/token/enabled，至少一项；token 省略保持、null 清除、字符串设置；拒绝未知字段。 */
export function validateMcpServerPatch(body: unknown): McpServerPatchInput | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0) return null;
  for (const key of keys) {
    if (!PATCH_FIELDS.has(key)) return null;
  }
  const patch: McpServerPatchInput = {};
  if (Object.prototype.hasOwnProperty.call(record, 'name')) {
    const name = validateMcpServerName(record.name);
    if (!name) return null;
    patch.name = name;
  }
  if (Object.prototype.hasOwnProperty.call(record, 'url')) {
    const url = validateMcpServerUrl(record.url);
    if (!url) return null;
    patch.url = url;
  }
  if (Object.prototype.hasOwnProperty.call(record, 'token')) {
    if (record.token === null) {
      patch.token = null;
    } else {
      const token = validateMcpToken(record.token);
      if (!token) return null;
      patch.token = token;
    }
  }
  if (Object.prototype.hasOwnProperty.call(record, 'enabled')) {
    const enabled = validateMcpEnabled(record.enabled);
    if (enabled === null) return null;
    patch.enabled = enabled;
  }
  return patch;
}

/**
 * 外部工具命名：`mcp__<服务器名>__<清洗后的远程工具名>`。
 * 远程工具名转小写，非 `[a-z0-9_-]` 字符替换为 `_`，空名回退 `tool`，超长截断至总长 ≤64；
 * 服务器名已由调用方校验，结果始终满足工具名规则（小写字母开头，仅小写字母、数字、下划线与连字符）。
 */
export function sanitizeMcpToolName(serverName: string, remoteName: string): string {
  const prefix = `mcp__${serverName}__`;
  let cleaned = remoteName.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  if (cleaned.length === 0) cleaned = 'tool';
  const maxRemote = MCP_TOOL_NAME_MAX - prefix.length;
  if (maxRemote <= 0) return prefix.slice(0, MCP_TOOL_NAME_MAX);
  if (cleaned.length > maxRemote) cleaned = cleaned.slice(0, maxRemote);
  const name = `${prefix}${cleaned}`;
  return TOOL_NAME_PATTERN.test(name) ? name : `${prefix}tool`.slice(0, MCP_TOOL_NAME_MAX);
}

/** 远程工具说明：折叠空白、截断 300 字符（超长以 `…` 结尾）；空则回退「外部 MCP 工具」。 */
export function cleanMcpDescription(value: unknown): string {
  if (typeof value !== 'string') return '外部 MCP 工具';
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return '外部 MCP 工具';
  if (collapsed.length <= MCP_DESCRIPTION_MAX) return collapsed;
  return `${collapsed.slice(0, MCP_DESCRIPTION_MAX - 1)}…`;
}

export const EMPTY_MCP_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false,
};

/**
 * 远程 `inputSchema` 规范化：仅接受普通对象且 `type` 为 `object`（或未写），否则回退空对象 schema；
 * 序列化后超过 20000 字符时回退空对象 schema，避免异常服务撑爆上游请求。
 */
export function normalizeMcpInputSchema(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ...EMPTY_MCP_INPUT_SCHEMA };
  }
  const record = value as Record<string, unknown>;
  if (record.type !== undefined && record.type !== 'object') {
    return { ...EMPTY_MCP_INPUT_SCHEMA };
  }
  const properties =
    typeof record.properties === 'object' && record.properties !== null && !Array.isArray(record.properties)
      ? (record.properties as Record<string, unknown>)
      : {};
  const schema: Record<string, unknown> = { ...record, type: 'object', properties };
  try {
    if (JSON.stringify(schema).length > MCP_INPUT_SCHEMA_MAX_CHARS) {
      return { ...EMPTY_MCP_INPUT_SCHEMA };
    }
  } catch {
    return { ...EMPTY_MCP_INPUT_SCHEMA };
  }
  return schema;
}

export interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  result?: unknown;
  error?: unknown;
}

/** 从单个 JSON 值中取出与期望 id 匹配的 JSON-RPC 响应（兼容批量数组）；未找到返回 null。 */
export function pickJsonRpcMessage(payload: unknown, expectedId?: number): JsonRpcMessage | null {
  const candidates = Array.isArray(payload) ? payload : [payload];
  for (const item of candidates) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const message = item as JsonRpcMessage;
    if (expectedId === undefined) {
      if (message.result !== undefined || message.error !== undefined) return message;
      continue;
    }
    if (message.id === expectedId) return message;
  }
  return null;
}

/**
 * 从 `text/event-stream` 文本中提取与期望 id 匹配的 JSON-RPC 响应：
 * 按空行分事件，拼接同事件内多行 `data:`；忽略注释行与非 JSON 数据行；未找到返回 null。
 */
export function pickJsonRpcFromSse(text: string, expectedId: number): JsonRpcMessage | null {
  const lines = text.split(/\r?\n/);
  let dataLines: string[] = [];
  const flush = (): JsonRpcMessage | null => {
    if (dataLines.length === 0) return null;
    const data = dataLines.join('\n').trim();
    dataLines = [];
    if (!data || data === '[DONE]') return null;
    try {
      return pickJsonRpcMessage(JSON.parse(data), expectedId);
    } catch {
      return null;
    }
  };
  for (const line of lines) {
    if (line === '') {
      const found = flush();
      if (found) return found;
      continue;
    }
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  }
  return flush();
}

export interface FormattedMcpToolResult {
  text: string;
  isError: boolean;
}

/**
 * 把 MCP `tools/call` 的 result 规范化为回传模型的文本：
 * `content` 数组中的文本项按换行拼接，非文本项以占位说明替代；`isError=true` 原样保留。
 */
export function formatMcpToolResult(result: unknown): FormattedMcpToolResult {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    return { text: '（无返回内容）', isError: false };
  }
  const record = result as Record<string, unknown>;
  const isError = record.isError === true;
  const content = Array.isArray(record.content) ? record.content : [];
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (entry.type === 'text' && typeof entry.text === 'string') {
      parts.push(entry.text);
    } else if (entry.type === 'image') {
      parts.push('[图片内容]');
    } else if (entry.type === 'audio') {
      parts.push('[音频内容]');
    } else if (entry.type === 'resource' || entry.type === 'resource_link') {
      parts.push('[资源内容]');
    } else {
      parts.push('[非文本内容]');
    }
  }
  const text = parts.join('\n').trim();
  return { text: text.length > 0 ? text : '（无返回内容）', isError };
}
