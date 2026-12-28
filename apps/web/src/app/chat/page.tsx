import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { AppNav } from '@/components/AppNav';
import {
  ChatMessage,
  fetchConversationDetail,
  fetchConversations,
  fetchMe,
  fetchModelConfig,
  toCookieHeader,
} from '@/lib/server-api';
import { ChatClient } from './ChatClient';

export const dynamic = 'force-dynamic';

export default async function ChatPage(props: {
  searchParams: Promise<{ c?: string | string[] }>;
}) {
  const cookieStore = await cookies();
  const cookieHeader = toCookieHeader(cookieStore.getAll());
  const me = await fetchMe(cookieHeader);
  if (!me) redirect('/login?redirect=%2Fchat');

  const [conversations, modelConfig] = await Promise.all([
    fetchConversations(cookieHeader),
    fetchModelConfig(cookieHeader),
  ]);

  const searchParams = await props.searchParams;
  const rawId = Array.isArray(searchParams.c) ? searchParams.c[0] : searchParams.c;
  let activeId: string | null = null;
  let initialMessages: ChatMessage[] = [];

  // 指定会话仅在属于当前空间时打开；未指定时默认打开最近更新的会话
  const target = rawId
    ? conversations.find((item) => item.id === rawId)?.id ?? null
    : conversations[0]?.id ?? null;
  if (target) {
    const detail = await fetchConversationDetail(cookieHeader, target);
    if (detail) {
      activeId = detail.conversation.id;
      initialMessages = detail.messages;
    }
  }

  return (
    <main className="app">
      <AppNav username={me.user.username} active="chat" />
      <ChatClient
        initialConversations={conversations}
        initialActiveId={activeId}
        initialMessages={initialMessages}
        modelConfigured={modelConfig !== null}
      />
    </main>
  );
}
