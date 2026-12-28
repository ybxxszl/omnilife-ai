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
    <main className="home">
      <nav className="home-nav">
        <div className="brand">
          <BrandMark size={26} />
          <span>
            OmniLife <i>AI</i>
          </span>
        </div>
        <div className="right">
          <span className="who">
            你好，<b>{me.user.username}</b>
          </span>
          <LogoutButton />
        </div>
      </nav>

      <div className="home-main">
        <section className="home-head">
          <p className="overline">Overview — 个人空间概览</p>
          <h1>
            欢迎回来，<em>{me.user.username}</em>。
          </h1>
          <p className="sub">今天也由一个安静的空间开始。</p>
        </section>

        <div className="home-grid">
          <article className="entry">
            <p className="idx">
              <b>01</b> 个人空间
            </p>
            <h2>{me.workspace.name}</h2>
            <p className="desc">你的数据、偏好与能力都归属于这个空间，不必担心它们流向别处。</p>
            <div className="tags">
              <span className="tag">● 当前空间</span>
              <span className="id">ID · {me.workspace.id}</span>
            </div>
          </article>

          <article className="entry">
            <p className="idx">
              <b>02</b> 账号
            </p>
            <div className="who-row">
              <span className="avatar" aria-hidden="true">
                {initial}
              </span>
              <b>{me.user.username}</b>
            </div>
            <dl>
              <div>
                <dt>登录方式</dt>
                <dd>密码登录</dd>
              </div>
              <div>
                <dt>会话状态</dt>
                <dd className="ok">已登录</dd>
              </div>
            </dl>
          </article>
        </div>
      </div>

      <footer className="home-foot">
        <span>OmniLife AI — 生活与工作的全能个人 AI 中枢</span>
        <span>EST. 2026</span>
      </footer>
    </main>
  );
}
