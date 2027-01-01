import type { ContextNotice } from './chat-context';

export const API_INTERNAL_URL = process.env.API_INTERNAL_URL || 'http://127.0.0.1:3001';

export interface CurrentUser {
  id: string;
  username: string;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
}

export interface Me {
  user: CurrentUser;
  workspace: WorkspaceInfo;
}

export interface AgentSummary {
  id: string;
  slug: string;
  name: string;
  emoji: string;
  theme: string;
  isDefault: boolean;
}

export interface ConversationAgent {
  id: string;
  slug: string;
  name: string;
  emoji: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  agentId: string;
  agent: ConversationAgent;
}

export type HistoryToolCallStatus = 'done' | 'failed' | 'denied' | 'timeout';

/** 助手消息附带的工具调用历史回放（D-062）：只读展示，不含工具完整返回内容。 */
export interface HistoryToolCall {
  id: string;
  name: string;
  kind: 'read' | 'write';
  status: HistoryToolCallStatus;
  arguments: string;
  summary: string;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  toolCalls?: HistoryToolCall[];
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  messages: ChatMessage[];
  /** 上下文提示（D-064）：历史被裁剪时附带；未裁剪时不返回。 */
  context?: ContextNotice;
}

/** 服务端请求的失败原因：登录失效（401）与后端/网络故障严格区分，避免 API 故障被呈现为登录过期。 */
export type ApiFailure = 'unauthenticated' | 'unavailable';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; failure: ApiFailure };

export interface ApiFetchOptions {
  /** 仅供单元测试注入替身，缺省使用全局 fetch。 */
  fetchImpl?: typeof fetch;
}

async function getJson<T>(path: string, cookieHeader: string | undefined, options: ApiFetchOptions = {}): Promise<ApiResult<T>> {
  // 无 Cookie 与 401 同义：都是未登录，允许页面按登录失效处理
  if (!cookieHeader) return { ok: false, failure: 'unauthenticated' };
  const fetchImpl = options.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(`${API_INTERNAL_URL}${path}`, {
      headers: { cookie: cookieHeader },
      cache: 'no-store',
    });
  } catch {
    return { ok: false, failure: 'unavailable' };
  }
  if (res.status === 401) return { ok: false, failure: 'unauthenticated' };
  if (!res.ok) return { ok: false, failure: 'unavailable' };
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, failure: 'unavailable' };
  }
}

/** 会话态唯一来源：经 /api/auth/me 获取（服务端组件透传 Cookie）。 */
export async function fetchMe(cookieHeader: string | undefined, options?: ApiFetchOptions): Promise<ApiResult<Me>> {
  return getJson<Me>('/api/auth/me', cookieHeader, options);
}

/** 模型服务是否已配置（D-031）：失败时返回 null（调用方按已配置渲染，不显示误导性的未配置提示）。 */
export async function fetchChatStatus(cookieHeader: string | undefined, options?: ApiFetchOptions): Promise<boolean | null> {
  const result = await getJson<{ modelConfigured: boolean }>('/api/chat/status', cookieHeader, options);
  return result.ok && typeof result.data?.modelConfigured === 'boolean' ? result.data.modelConfigured : null;
}

export async function fetchAgents(
  cookieHeader: string | undefined,
  options?: ApiFetchOptions,
): Promise<ApiResult<AgentSummary[]>> {
  const result = await getJson<{ agents: AgentSummary[] }>('/api/agents', cookieHeader, options);
  if (!result.ok) return result;
  if (!Array.isArray(result.data?.agents)) return { ok: false, failure: 'unavailable' };
  return { ok: true, data: result.data.agents };
}

export async function fetchConversations(
  cookieHeader: string | undefined,
  options?: ApiFetchOptions,
): Promise<ApiResult<ConversationSummary[]>> {
  const result = await getJson<{ conversations: ConversationSummary[] }>('/api/conversations', cookieHeader, options);
  if (!result.ok) return result;
  // 200 但结构异常不是「空列表」：按服务不可用处理，避免后端故障被渲染成「还没有会话」
  if (!Array.isArray(result.data?.conversations)) return { ok: false, failure: 'unavailable' };
  return { ok: true, data: result.data.conversations };
}

export async function fetchConversationDetail(
  cookieHeader: string | undefined,
  id: string,
  options?: ApiFetchOptions,
): Promise<ApiResult<ConversationDetail>> {
  return getJson<ConversationDetail>(`/api/conversations/${encodeURIComponent(id)}`, cookieHeader, options);
}

export function toCookieHeader(cookies: { name: string; value: string }[]): string | undefined {
  if (cookies.length === 0) return undefined;
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}
