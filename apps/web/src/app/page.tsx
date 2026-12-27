import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { fetchMe, toCookieHeader } from '@/lib/server-api';
import { LogoutButton } from './LogoutButton';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const cookieStore = await cookies();
  const me = await fetchMe(toCookieHeader(cookieStore.getAll()));
  if (!me) redirect('/login?redirect=%2F');

  return (
    <main>
      <h1>OmniLife AI</h1>
      <section>
        <p>当前用户：{me.user.username}</p>
        <p>个人空间：{me.workspace.name}</p>
      </section>
      <LogoutButton />
    </main>
  );
}
