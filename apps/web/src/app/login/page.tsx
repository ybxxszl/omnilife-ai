import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { BrandMark } from '@/components/BrandMark';
import { ServiceUnavailable } from '@/components/ServiceUnavailable';
import { sanitizeRedirect } from '@/lib/redirect';
import { fetchMe, toCookieHeader } from '@/lib/server-api';
import { LoginForm } from './LoginForm';

export const dynamic = 'force-dynamic';

export default async function LoginPage(props: {
  searchParams: Promise<{ redirect?: string | string[] }>;
}) {
  const cookieStore = await cookies();
  const me = await fetchMe(toCookieHeader(cookieStore.getAll()));
  if (me.ok) redirect('/');
  if (me.failure === 'unavailable') return <ServiceUnavailable />;

  const searchParams = await props.searchParams;
  const rawRedirect = Array.isArray(searchParams.redirect) ? searchParams.redirect[0] : searchParams.redirect;
  const appOrigin = process.env.APP_ORIGIN ?? '';
  if (!appOrigin) {
    console.warn('APP_ORIGIN 未配置：登录回跳目标校验将一律回退到 /');
  }
  const target = sanitizeRedirect(rawRedirect, appOrigin);

  return (
    <main className="login">
      <section className="login-brand" aria-label="OmniLife AI">
        <div className="topline">
          <BrandMark size={26} />
          <span>
            OmniLife <i>AI</i>
          </span>
          <span className="no">NO. 01 — 2026</span>
        </div>

        <div>
          <p className="kicker">A quiet home for your days</p>
          <h1>
            把生活与工作，
            <br />
            收进<em>同一个</em>空间。
          </h1>
          <p className="lede">不喧哗、不追踪、不替你决定。只把你每天的琐碎与重要，安静地放在一处。</p>
        </div>

        <div className="foot">
          <span>单用户</span>
          <span>自托管</span>
          <span>数据由你掌控</span>
        </div>
      </section>

      <div className="login-form-wrap">
        <div className="form">
          <p className="eyebrow">Sign in</p>
          <h2 className="title">欢迎回来</h2>
          <p className="hint">使用管理员账号继续</p>
          <LoginForm target={target} />
          <p className="fine">会话保持 7 天 · Cookie 仅用于登录</p>
        </div>
      </div>
    </main>
  );
}
