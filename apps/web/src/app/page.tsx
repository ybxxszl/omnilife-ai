import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { BrandMark } from '@/components/BrandMark';
import { fetchMe, toCookieHeader } from '@/lib/server-api';
import { LogoutButton } from './LogoutButton';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const cookieStore = await cookies();
  const me = await fetchMe(toCookieHeader(cookieStore.getAll()));
  if (!me) redirect('/login?redirect=%2F');

  const initial = me.user.username.trim().charAt(0) || '?';

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="brand-lockup">
          <BrandMark size={34} />
          <span className="brand-name">
            OmniLife <em>AI</em>
          </span>
        </div>

        <div className="app-header__right">
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">
              {initial}
            </span>
            <span className="user-chip__name">{me.user.username}</span>
          </div>
          <LogoutButton />
        </div>
      </header>

      <div className="app-main">
        <section className="dash-head rise">
          <p className="eyebrow">Overview</p>
          <h1 className="dash-title">欢迎回来，{me.user.username}</h1>
          <p className="dash-sub">这是你的个人空间概览 —— 一切从这里开始。</p>
        </section>

        <div className="dash-grid">
          <article className="card card--hero rise rise-1">
            <div className="orbit" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>

            <p className="card-kicker">个人空间</p>
            <h2 className="workspace-name">{me.workspace.name}</h2>
            <p className="card-desc">你的数据、偏好与能力都归属于这个空间。</p>

            <div className="card-foot">
              <span className="pill">
                <span className="pill-dot" aria-hidden="true" />
                当前空间
              </span>
              <span className="id-tag" title={me.workspace.id}>
                ID · {me.workspace.id}
              </span>
            </div>
          </article>

          <article className="card rise rise-2">
            <div className="account-head">
              <span className="avatar avatar--lg" aria-hidden="true">
                {initial}
              </span>
              <div>
                <p className="card-kicker">账号</p>
                <h2 className="account-name">{me.user.username}</h2>
              </div>
            </div>

            <dl className="info-list">
              <div className="info-row">
                <dt>登录方式</dt>
                <dd>密码登录</dd>
              </div>
              <div className="info-row">
                <dt>会话状态</dt>
                <dd>
                  <span className="status-dot" aria-hidden="true" />
                  已登录
                </dd>
              </div>
            </dl>
          </article>
        </div>
      </div>

      <footer className="app-footer">
        <p>OmniLife AI · 生活与工作的全能个人 AI 中枢</p>
      </footer>
    </main>
  );
}
