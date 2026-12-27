import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { sanitizeRedirect } from '@/lib/redirect';
import { fetchMe, toCookieHeader } from '@/lib/server-api';
import { LoginForm } from './LoginForm';

export const dynamic = 'force-dynamic';

export default async function LoginPage(props: {
  searchParams: Promise<{ redirect?: string | string[] }>;
}) {
  const cookieStore = await cookies();
  const me = await fetchMe(toCookieHeader(cookieStore.getAll()));
  if (me) redirect('/');

  const searchParams = await props.searchParams;
  const rawRedirect = Array.isArray(searchParams.redirect) ? searchParams.redirect[0] : searchParams.redirect;
  const appOrigin = process.env.APP_ORIGIN ?? '';
  if (!appOrigin) {
    console.warn('APP_ORIGIN 未配置：登录回跳目标校验将一律回退到 /');
  }
  const target = sanitizeRedirect(rawRedirect, appOrigin);

  return (
    <main>
      <h1>登录 OmniLife AI</h1>
      <LoginForm target={target} />
    </main>
  );
}
