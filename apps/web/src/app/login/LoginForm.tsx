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
  const [showPassword, setShowPassword] = useState(false);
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
    <form className="form-stack" method="post" onSubmit={onSubmit}>
      <div className="field">
        <label className="field-label" htmlFor="username">
          用户名
        </label>
        <div className="input-shell">
          <input
            className="input"
            id="username"
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="输入用户名"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
          />
        </div>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="password">
          密码
        </label>
        <div className="input-shell input-shell--password">
          <input
            className="input"
            id="password"
            name="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="输入密码"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-describedby={error ? 'login-error' : undefined}
            required
          />
          <button
            type="button"
            className="input-affix"
            onClick={() => setShowPassword((visible) => !visible)}
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            aria-pressed={showPassword}
          >
            {showPassword ? '隐藏' : '显示'}
          </button>
        </div>
      </div>

      {error ? (
        <div className="alert" id="login-error" role="alert">
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.6" />
            <path d="M10 6.2v4.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="10" cy="13.4" r="0.9" fill="currentColor" />
          </svg>
          <span>{error}</span>
        </div>
      ) : null}

      <button type="submit" className="btn btn--primary" disabled={submitting} aria-busy={submitting}>
        {submitting ? (
          <>
            <span className="spinner" aria-hidden="true" />
            登录中…
          </>
        ) : (
          <>
            登录
            <svg className="btn__arrow" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3 8h9.5M8.5 4l3.8 4-3.8 4"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </>
        )}
      </button>
    </form>
  );
}
