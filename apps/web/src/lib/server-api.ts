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

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  messages: ChatMessage[];
}

async function getJson<T>(path: string, cookieHeader: string | undefined): Promise<T | null> {
  if (!cookieHeader) return null;
  try {
    const res = await fetch(`${API_INTERNAL_URL}${path}`, {
      headers: { cookie: cookieHeader },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** 会话态唯一来源：经 /api/auth/me 获取（服务端组件透传 Cookie）。 */
export async function fetchMe(cookieHeader: string | undefined): Promise<Me | null> {
  return getJson<Me>('/api/auth/me', cookieHeader);
}

/** 模型服务是否已配置（D-031）：失败或非 2xx 返回 null（调用方按已配置渲染，不显示误导性的未配置提示）。 */
export async function fetchChatStatus(cookieHeader: string | undefined): Promise<boolean | null> {
  const data = await getJson<{ modelConfigured: boolean }>('/api/chat/status', cookieHeader);
  return typeof data?.modelConfigured === 'boolean' ? data.modelConfigured : null;
}

export async function fetchConversations(cookieHeader: string | undefined): Promise<ConversationSummary[]> {
  const data = await getJson<{ conversations: ConversationSummary[] }>('/api/conversations', cookieHeader);
  return data?.conversations ?? [];
}

export async function fetchConversationDetail(
  cookieHeader: string | undefined,
  id: string,
): Promise<ConversationDetail | null> {
  return getJson<ConversationDetail>(`/api/conversations/${encodeURIComponent(id)}`, cookieHeader);
}

export function toCookieHeader(cookies: { name: string; value: string }[]): string | undefined {
  if (cookies.length === 0) return undefined;
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}
