'use client';

import { useState } from 'react';

export function LogoutButton() {
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } finally {
      window.location.assign('/login');
    }
  }

  return (
    <button type="button" className="btn btn--ghost" onClick={logout} disabled={busy} aria-busy={busy}>
      {busy ? '退出中…' : '退出登录'}
    </button>
  );
}
