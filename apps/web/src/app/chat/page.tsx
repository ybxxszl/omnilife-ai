import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { HomeView } from '@/app/HomeView';
import type { ContextNotice } from '@/lib/chat-context';
import { ServiceUnavailable } from '@/components/ServiceUnavailable';
import {
  ChatMessage,
  fetchAgents,
  fetchChatStatus,
  fetchConversationDetail,
  fetchConversations,
  fetchMe,
  toCookieHeader,
} from '@/lib/server-api';

export const dynamic = 'force-dynamic';

export default async function ChatPage(props: {
  searchParams: Promise<{ c?: string | string[] }>;
}) {
  const cookieStore = await cookies();
  const cookieHeader = toCookieHeader(cookieStore.getAll());
  const me = await fetchMe(cookieHeader);
  if (!me.ok) {
    if (me.failure === 'unavailable') return <ServiceUnavailable />;
    redirect('/login?redirect=%2Fchat');
  }

  const searchParams = await props.searchParams;
  const rawId = Array.isArray(searchParams.c) ? searchParams.c[0] : searchParams.c;

  const [conversationsResult, modelConfigured, agentsResult] = await Promise.all([
    fetchConversations(cookieHeader),
    fetchChatStatus(cookieHeader),
    fetchAgents(cookieHeader),
  ]);
  if (!conversationsResult.ok) {
    if (conversationsResult.failure === 'unavailable') return <ServiceUnavailable />;
    redirect('/login?redirect=%2Fchat');
  }
  if (!agentsResult.ok) {
    if (agentsResult.failure === 'unavailable') return <ServiceUnavailable />;
    redirect('/login?redirect=%2Fchat');
  }
  const conversations = conversationsResult.data;

  // 指定会话仅在属于当前空间时打开；不存在或属于他空间（含 404）统一回退最近会话
  const target = rawId
    ? conversations.find((item) => item.id === rawId)?.id ?? conversations[0]?.id ?? null
    : conversations[0]?.id ?? null;
  let activeId: string | null = null;
  let initialMessages: ChatMessage[] = [];
  let initialContext: ContextNotice | null = null;
  if (target) {
    activeId = target;
    const detail = await fetchConversationDetail(cookieHeader, target);
    // 详情失败不能吞成「空会话」：服务故障显示服务不可用，登录失效重定向（D-035）
    if (!detail.ok) {
      if (detail.failure === 'unavailable') return <ServiceUnavailable />;
      redirect('/login?redirect=%2Fchat');
    }
    activeId = detail.data.conversation.id;
    initialMessages = detail.data.messages;
    initialContext = detail.data.context ?? null;
  }

  return (
    <HomeView
      username={me.data.user.username}
      workspace={me.data.workspace}
      modelConfigured={modelConfigured}
      agents={agentsResult.data}
      initialOpen
      initialLoaded
      initialConversations={conversations}
      initialActiveId={activeId}
      initialMessages={initialMessages}
      initialContext={initialContext}
    />
  );
}
