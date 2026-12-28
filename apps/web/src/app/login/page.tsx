import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { BrandMark } from '@/components/BrandMark';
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
    <main className="auth-shell">
      <section className="auth-brand" aria-label="OmniLife AI">
        <div className="brand-lockup">
          <BrandMark size={42} />
          <span className="brand-name">
            OmniLife <em>AI</em>
          </span>
        </div>

        <div className="auth-brand__mid">
          <p className="eyebrow">Personal AI Hub</p>
          <p className="auth-headline">
            生活与工作，
            <br />
            收进同一个空间。
          </p>
          <p className="auth-copy">
            OmniLife AI 是你的全能个人 AI 中枢 —— 把每一天的琐碎与重要，安放在一个由你掌控的空间里。
          </p>
        </div>

        <p className="auth-meta">单用户 · 自托管 · 数据由你掌控</p>

        <div className="orbit auth-orbit" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-card rise">
          <div className="auth-card__mobile-brand">
            <BrandMark size={34} />
            <span className="brand-name">
              OmniLife <em>AI</em>
            </span>
          </div>

          <p className="eyebrow">Welcome back</p>
          <h1 className="auth-title">欢迎回来</h1>
          <p className="auth-sub">使用管理员账号登录，进入你的个人空间。</p>

          <LoginForm target={target} />
        </div>

        <p className="auth-footnote">© {new Date().getFullYear()} OmniLife AI</p>
      </section>
    </main>
  );
}
