import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { HomeView } from '@/app/HomeView';
import {
  ChatMessage,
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
  if (!me) redirect('/login?redirect=%2Fchat');

  const searchParams = await props.searchParams;
  const rawId = Array.isArray(searchParams.c) ? searchParams.c[0] : searchParams.c;

  const [conversations, modelConfigured] = await Promise.all([
    fetchConversations(cookieHeader),
    fetchChatStatus(cookieHeader),
  ]);

  // 指定会话仅在属于当前空间时打开；不存在或属于他空间（含 404）统一回退最近会话
  const target = rawId
    ? conversations.find((item) => item.id === rawId)?.id ?? conversations[0]?.id ?? null
    : conversations[0]?.id ?? null;
  let activeId: string | null = null;
  let initialMessages: ChatMessage[] = [];
  if (target) {
    // 列表里存在该会话：即使详情请求失败也保留标题与空消息区，避免与侧栏列表矛盾
    activeId = target;
    const detail = await fetchConversationDetail(cookieHeader, target);
    if (detail) {
      activeId = detail.conversation.id;
      initialMessages = detail.messages;
    }
  }

  return (
    <HomeView
      username={me.user.username}
      workspace={me.workspace}
      modelConfigured={modelConfigured}
      initialOpen
      initialLoaded
      initialConversations={conversations}
      initialActiveId={activeId}
      initialMessages={initialMessages}
    />
  );
}
