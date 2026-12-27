'use client';

import { useState } from 'react';

const ERROR_TEXT: Record<string, string> = {
  INVALID_CREDENTIALS: '用户名或密码错误',
  TOO_MANY_ATTEMPTS: '登录尝试过于频繁，请稍后再试',
  VALIDATION_ERROR: '请输入用户名和密码',
  FORBIDDEN_ORIGIN: '请求来源不被允许',
};

export function LoginForm({ target }: { target: string }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ username, password }),
      });
      if (res.ok) {
        window.location.assign(target);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { code?: string };
      setError(ERROR_TEXT[data.code ?? ''] ?? '登录失败，请稍后再试');
    } catch {
      setError('网络错误，请稍后再试');
    } finally {
      setSubmitting(false);
    }
  }

  // 保留 method="post"：脚本未加载时原生提交也不会把密码放进查询串；正常路径由 onSubmit 拦截
  return (
    <form method="post" onSubmit={onSubmit}>
      <div>
        <label htmlFor="username">用户名</label>
        <input
          id="username"
          name="username"
          type="text"
          autoComplete="username"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          required
        />
      </div>
      <div>
        <label htmlFor="password">密码</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </div>
      {error ? <p role="alert">{error}</p> : null}
      <button type="submit" disabled={submitting}>
        {submitting ? '登录中…' : '登录'}
      </button>
    </form>
  );
}
