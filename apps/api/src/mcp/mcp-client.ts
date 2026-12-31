/**
 * 远程 MCP 客户端（REQ-20261231-mcp，D-060）：
 * 仅支持 HTTP Streamable 传输（JSON-RPC 2.0 over POST，响应兼容 application/json 与 text/event-stream）；
 * 每次操作执行 initialize → notifications/initialized → tools/list 或 tools/call。
 * 不执行本地命令、不跟随重定向；错误只带错误类型，不回显令牌、URL 查询串与远程响应体。
 */

import { ChatAbortedError } from '../chat/upstream';
import {
  JsonRpcMessage,
  MCP_PROTOCOL_VERSION,
  MCP_RESPONSE_MAX_CHARS,
  MCP_TOOLS_LIST_PAGES_MAX,
  MCP_TOOLS_PER_SERVER_MAX,
  MCP_TOOL_REMOTE_NAME_MAX,
  cleanMcpDescription,
  formatMcpToolResult,
  normalizeMcpInputSchema,
  pickJsonRpcFromSse,
  pickJsonRpcMessage,
} from './mcp-input';

export type McpClientErrorKind = 'network' | 'timeout' | 'http' | 'protocol' | 'rpc' | 'too_large' | 'unavailable';

export class McpClientError extends Error {
  constructor(public readonly kind: McpClientErrorKind) {
    super(`mcp ${kind}`);
    this.name = 'McpClientError';
  }
}

export interface McpEndpoint {
  name: string;
  url: string;
  token: string | null;
  timeoutMs: number;
}

export interface McpRemoteTool {
  remoteName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  ok: boolean;
  text: string;
}

interface PostOptions {
  sessionId?: string | null;
  signal?: AbortSignal;
  /** 期望的 JSON-RPC 响应 id；不传表示通知（无响应体要求，仅要求 2xx）。 */
  expectId?: number;
}

interface PostResult {
  message: JsonRpcMessage | null;
  sessionId: string | null;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

async function readSseForId(
  res: Response,
  expectId: number,
  state: { signal?: AbortSignal; timedOut: () => boolean },
): Promise<JsonRpcMessage | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        buffer += decoder.decode();
        return pickJsonRpcFromSse(buffer, expectId);
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length > MCP_RESPONSE_MAX_CHARS) {
        await reader.cancel().catch(() => undefined);
        throw new McpClientError('too_large');
      }
      const found = pickJsonRpcFromSse(buffer, expectId);
      if (found) {
        await reader.cancel().catch(() => undefined);
        return found;
      }
    }
  } catch (error) {
    if (error instanceof McpClientError) throw error;
    if (state.signal?.aborted) throw new ChatAbortedError();
    if (state.timedOut()) throw new McpClientError('timeout');
    throw new McpClientError('network');
  }
}

async function postMcp(endpoint: McpEndpoint, payload: Record<string, unknown>, options: PostOptions): Promise<PostResult> {
  const { sessionId = null, signal, expectId } = options;
  if (signal?.aborted) throw new ChatAbortedError();

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, endpoint.timeoutMs);
  const onAbort = (): void => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION,
    };
    if (endpoint.token) headers.authorization = `Bearer ${endpoint.token}`;
    if (sessionId) headers['mcp-session-id'] = sessionId;

    let res: Response;
    try {
      res = await fetch(endpoint.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
        redirect: 'manual',
      });
    } catch {
      if (signal?.aborted) throw new ChatAbortedError();
      if (timedOut) throw new McpClientError('timeout');
      throw new McpClientError('network');
    }

    if (signal?.aborted) throw new ChatAbortedError();
    const nextSession = res.headers.get('mcp-session-id') ?? sessionId;

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw new McpClientError('http');
    }
    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel().catch(() => undefined);
      throw new McpClientError('http');
    }
    if (expectId === undefined) {
      await res.arrayBuffer().catch(() => undefined);
      return { message: null, sessionId: nextSession };
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      const message = await readSseForId(res, expectId, { signal, timedOut: () => timedOut });
      if (!message) throw new McpClientError('protocol');
      if (message.error !== undefined) throw new McpClientError('rpc');
      return { message, sessionId: nextSession };
    }

    let text: string;
    try {
      text = await res.text();
    } catch {
      if (signal?.aborted) throw new ChatAbortedError();
      if (timedOut) throw new McpClientError('timeout');
      throw new McpClientError('network');
    }
    if (text.length > MCP_RESPONSE_MAX_CHARS) throw new McpClientError('too_large');
    let message: JsonRpcMessage | null = null;
    try {
      message = pickJsonRpcMessage(JSON.parse(text), expectId);
    } catch {
      message = pickJsonRpcFromSse(text, expectId);
    }
    if (!message) throw new McpClientError('protocol');
    if (message.error !== undefined) throw new McpClientError('rpc');
    return { message, sessionId: nextSession };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function openSession(endpoint: McpEndpoint, signal?: AbortSignal): Promise<{ sessionId: string | null }> {
  const init = await postMcp(
    endpoint,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'omnilife-ai', version: '0.1.0' },
      },
    },
    { signal, expectId: 1 },
  );
  if (typeof init.message?.result !== 'object' || init.message.result === null || Array.isArray(init.message.result)) {
    throw new McpClientError('protocol');
  }
  await postMcp(
    endpoint,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { sessionId: init.sessionId, signal },
  );
  return { sessionId: init.sessionId };
}

/** 发现远程工具：initialize → notifications/initialized → tools/list（支持 nextCursor 分页，最多 5 页 / 100 个）。 */
export async function fetchMcpTools(endpoint: McpEndpoint, signal?: AbortSignal): Promise<McpRemoteTool[]> {
  const { sessionId } = await openSession(endpoint, signal);
  const tools: McpRemoteTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MCP_TOOLS_LIST_PAGES_MAX; page += 1) {
    const result = await postMcp(
      endpoint,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: cursor ? { cursor } : {} },
      { sessionId, signal, expectId: 2 },
    );
    const payload = result.message?.result;
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new McpClientError('protocol');
    }
    const record = payload as Record<string, unknown>;
    const items = Array.isArray(record.tools) ? record.tools : [];
    for (const item of items) {
      if (tools.length >= MCP_TOOLS_PER_SERVER_MAX) break;
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.name !== 'string') continue;
      const remoteName = entry.name.trim();
      if (remoteName.length < 1 || remoteName.length > MCP_TOOL_REMOTE_NAME_MAX) continue;
      if (CONTROL_CHARS.test(remoteName)) continue;
      tools.push({
        remoteName,
        description: cleanMcpDescription(entry.description),
        inputSchema: normalizeMcpInputSchema(entry.inputSchema),
      });
    }
    const next = record.nextCursor;
    if (typeof next !== 'string' || next.length === 0) break;
    cursor = next;
  }
  return tools;
}

/** 调用远程工具：initialize → notifications/initialized → tools/call；远程 isError 映射为 ok=false。 */
export async function callMcpTool(
  endpoint: McpEndpoint,
  remoteName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<McpToolCallResult> {
  const { sessionId } = await openSession(endpoint, signal);
  const res = await postMcp(
    endpoint,
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: remoteName, arguments: args } },
    { sessionId, signal, expectId: 3 },
  );
  const formatted = formatMcpToolResult(res.message?.result);
  return { ok: !formatted.isError, text: formatted.text };
}
