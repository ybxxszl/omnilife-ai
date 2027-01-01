import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { HomeView } from '@/app/HomeView';
import { ServiceUnavailable } from '@/components/ServiceUnavailable';
import { fetchAgents, fetchChatStatus, fetchMe, toCookieHeader } from '@/lib/server-api';

export const dynamic = 'force-dynamic';

/** 收件箱直达（D-065）：未登录跳登录，已登录自动展开收件箱抽屉（同一 HomeView，不另做独立页面）。 */
export default async function InboxPage() {
  const cookieStore = await cookies();
  const cookieHeader = toCookieHeader(cookieStore.getAll());
  const me = await fetchMe(cookieHeader);
  if (!me.ok) {
    if (me.failure === 'unavailable') return <ServiceUnavailable />;
    redirect('/login?redirect=%2Finbox');
  }

  const [modelConfigured, agentsResult] = await Promise.all([
    fetchChatStatus(cookieHeader),
    fetchAgents(cookieHeader),
  ]);
  if (!agentsResult.ok) {
    if (agentsResult.failure === 'unavailable') return <ServiceUnavailable />;
    redirect('/login?redirect=%2Finbox');
  }

  return (
    <HomeView
      username={me.data.user.username}
      workspace={me.data.workspace}
      modelConfigured={modelConfigured}
      agents={agentsResult.data}
      initialOpen={false}
      initialInboxOpen
      initialLoaded={false}
      initialConversations={[]}
      initialActiveId={null}
      initialMessages={[]}
    />
  );
}
