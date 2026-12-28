import Link from 'next/link';

import { BrandMark } from '@/components/BrandMark';
import { LogoutButton } from '@/app/LogoutButton';

export function AppNav({
  username,
  active,
}: {
  username: string;
  active: 'chat' | 'model';
}) {
  return (
    <nav className="app-nav">
      <Link className="brand" href="/">
        <BrandMark size={26} />
        <span>
          OmniLife <i>AI</i>
        </span>
      </Link>
      <div className="links">
        <Link className={active === 'chat' ? 'nav-link is-active' : 'nav-link'} href="/chat">
          对话中心
        </Link>
        <Link className={active === 'model' ? 'nav-link is-active' : 'nav-link'} href="/model">
          模型配置
        </Link>
        <span className="who">
          <b>{username}</b>
        </span>
        <LogoutButton />
      </div>
    </nav>
  );
}
