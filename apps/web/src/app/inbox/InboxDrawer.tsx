'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime } from '@/lib/memory-format';
import { describeUnread, type InboxItemSummary } from '@/lib/task-types';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface InboxDrawerProps {
  onClose(): void;
  onUnreadChange?(count: number): void;
}

/** 站内收件箱抽屉（D-063，REQ-20270101-scheduled-tasks）：定时任务投递结果的只读列表与已读标记。 */
export function InboxDrawer({ onClose, onUnreadChange }: InboxDrawerProps) {
  const [items, setItems] = useState<InboxItemSummary[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;

  const requestClose = useCallback((): void => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const data = await memoryRequest<{ items: InboxItemSummary[]; unreadCount: number }>('/api/inbox?limit=50');
        if (cancelled) return;
        setItems(data.items);
        setUnreadCount(data.unreadCount);
        onUnreadChangeRef.current?.(data.unreadCount);
        setLoading(false);
      } catch (caught) {
        if (cancelled) return;
        setError(errorMessage(caught));
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();
    const focusesInside = (target: EventTarget | null): boolean => {
      const root = dialogRef.current;
      return Boolean(root && target instanceof Node && root.contains(target));
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.offsetParent !== null,
      );
      if (focusables.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !focusesInside(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !focusesInside(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (event: FocusEvent): void => {
      if (focusesInside(event.target)) return;
      closeBtnRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [requestClose]);

  async function markRead(item: InboxItemSummary): Promise<void> {
    if (item.readAt) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await memoryRequest(`/api/inbox/${encodeURIComponent(item.id)}/read`, { method: 'POST' });
      setItems((prev) =>
        prev.map((row) => (row.id === item.id ? { ...row, readAt: row.readAt ?? new Date().toISOString() } : row)),
      );
      setUnreadCount((prev) => {
        const next = Math.max(0, prev - 1);
        onUnreadChangeRef.current?.(next);
        return next;
      });
      setNotice('已标为已读。');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function markAllRead(): Promise<void> {
    if (unreadCount === 0) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await memoryRequest<{ updated: number; unreadCount: number }>('/api/inbox/read-all', { method: 'POST' });
      const now = new Date().toISOString();
      setItems((prev) => prev.map((row) => (row.readAt ? row : { ...row, readAt: now })));
      setUnreadCount(0);
      onUnreadChangeRef.current?.(0);
      setNotice('已全部标为已读。');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="drawer-root">
      <div className="drawer-backdrop" aria-hidden="true" onClick={requestClose} />
      <aside
        ref={dialogRef}
        id="inbox-drawer"
        className="memory-drawer inbox-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="inbox-drawer-title"
        tabIndex={-1}
      >
        <header className="drawer-head">
          <div className="drawer-head-title">
            <p className="overline">OmniLife AI</p>
            <h2 id="inbox-drawer-title">收件箱</h2>
            <p className="memory-subtitle">定时任务投递过来的结果，都会安静地放在这里。</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="drawer-close"
            aria-label="关闭收件箱"
            onClick={requestClose}
          >
            ×
          </button>
        </header>

        <div className="memory-body">
          <div className="memory-panel">
            <div className="mem-toolbar">
              <p className="mem-hint">{describeUnread(unreadCount)}</p>
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={() => void markAllRead()}
                disabled={busy || unreadCount === 0}
              >
                全部标为已读
              </button>
            </div>

            {notice ? (
              <div className="notice notice--ok" role="status">
                {notice}
              </div>
            ) : null}

            {error ? (
              <div className="notice notice--error" role="alert">
                {error}{' '}
                <button type="button" className="icon-btn" onClick={() => setReloadKey((value) => value + 1)}>
                  重试
                </button>
              </div>
            ) : null}

            {loading ? (
              <p className="mem-empty">正在加载收件箱…</p>
            ) : items.length === 0 ? (
              <div className="mem-empty">
                <p>收件箱是空的。</p>
                <p className="mem-hint">在平台管理的「定时任务」里把投递方式选成「投递到收件箱」，执行结果就会出现在这里。</p>
              </div>
            ) : (
              <ul className="inbox-list">
                {items.map((item) => {
                  const unread = !item.readAt;
                  return (
                    <li key={item.id} className={`inbox-item${unread ? ' is-unread' : ''}`} data-inbox-id={item.id}>
                      <div className="inbox-item-head">
                        <div>
                          <p className="inbox-item-title">{item.title}</p>
                          <div className="mem-meta">
                            <span className={`mem-chip${unread ? ' mem-chip--accent' : ''}`}>{unread ? '未读' : '已读'}</span>
                            {item.taskName ? <span>来自任务 · {item.taskName}</span> : <span>来自已删除的任务</span>}
                            <span>{formatDateTime(item.createdAt)}</span>
                          </div>
                        </div>
                        {unread ? (
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => void markRead(item)}
                            disabled={busy}
                            aria-label={`标为已读：${item.title}`}
                          >
                            标为已读
                          </button>
                        ) : null}
                      </div>
                      <p className="inbox-content">{item.content}</p>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
