import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { AppNav } from '@/components/AppNav';
import { fetchModelConfig, fetchMe, toCookieHeader } from '@/lib/server-api';
import { ModelConfigForm } from './ModelConfigForm';

export const dynamic = 'force-dynamic';

export default async function ModelPage() {
  const cookieStore = await cookies();
  const cookieHeader = toCookieHeader(cookieStore.getAll());
  const me = await fetchMe(cookieHeader);
  if (!me) redirect('/login?redirect=%2Fmodel');

  const config = await fetchModelConfig(cookieHeader);

  return (
    <main className="app">
      <AppNav username={me.user.username} active="model" />
      <div className="app-main">
        <header className="app-head">
          <p className="overline">Model — 模型服务</p>
          <h1>模型配置</h1>
          <p className="sub">
            接入任意 OpenAI 兼容服务：填写 Base URL、API Key 与模型名。API Key 加密保存，界面只显示掩码。
          </p>
        </header>
        <ModelConfigForm initialConfig={config} />
      </div>
    </main>
  );
}
