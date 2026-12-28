import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { HomeView } from '@/app/HomeView';
import { fetchChatStatus, fetchMe, toCookieHeader } from '@/lib/server-api';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const cookieStore = await cookies();
  const cookieHeader = toCookieHeader(cookieStore.getAll());
  const me = await fetchMe(cookieHeader);
  if (!me) redirect('/login?redirect=%2F');

  const modelConfigured = await fetchChatStatus(cookieHeader);

  return (
    <HomeView
      username={me.user.username}
      workspace={me.workspace}
      modelConfigured={modelConfigured}
      initialOpen={false}
      initialLoaded={false}
      initialConversations={[]}
      initialActiveId={null}
      initialMessages={[]}
    />
  );
}
