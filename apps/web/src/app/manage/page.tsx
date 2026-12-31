import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { HomeView } from '@/app/HomeView';
import { ServiceUnavailable } from '@/components/ServiceUnavailable';
import { fetchAgents, fetchChatStatus, fetchMe, toCookieHeader } from '@/lib/server-api';

export const dynamic = 'force-dynamic';

export default async function ManagePage() {
  const cookieStore = await cookies();
  const cookieHeader = toCookieHeader(cookieStore.getAll());
  const me = await fetchMe(cookieHeader);
  if (!me.ok) {
    if (me.failure === 'unavailable') return <ServiceUnavailable />;
    redirect('/login?redirect=%2Fmanage');
  }

  const [modelConfigured, agentsResult] = await Promise.all([
    fetchChatStatus(cookieHeader),
    fetchAgents(cookieHeader),
  ]);
  if (!agentsResult.ok) {
    if (agentsResult.failure === 'unavailable') return <ServiceUnavailable />;
    redirect('/login?redirect=%2Fmanage');
  }

  return (
    <HomeView
      username={me.data.user.username}
      workspace={me.data.workspace}
      modelConfigured={modelConfigured}
      agents={agentsResult.data}
      initialOpen={false}
      initialMemoryOpen={false}
      initialManageOpen
      initialLoaded={false}
      initialConversations={[]}
      initialActiveId={null}
      initialMessages={[]}
    />
  );
}
