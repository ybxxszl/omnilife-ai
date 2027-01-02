'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime } from '@/lib/memory-format';
import {
  INBOX_PAGE_SIZE,
  INBOX_TASK_FILTER_ALL,
  INBOX_TASK_FILTER_NONE,
  buildInboxQuery,
  describeInboxEmpty,
  describeUnread,
  formatInboxExportName,
  highlightKeyword,
  localTimeToIso,
  validateInboxTimeRange,
  type InboxItemSummary,
  type ScheduledTaskSummary,
} from '@/lib/task-types';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface InboxListResponse {
  items: InboxItemSummary[];
  unreadCount: number;
  nextCursor: string | null;
}

interface InboxExportResponse {
  generatedAt: string;
  total: number;
  truncated: boolean;
  items: InboxItemSummary[];
}

export interface InboxDrawerProps {
  onClose(): void;
  onUnreadChange?(count: number): void;
}

/** 关键词高亮渲染（D-068）：仅把匹配片段包进 `<mark>`，其余按纯文本输出，不注入 HTML。 */
function renderHighlighted(text: string, keyword: string) {
  const parts = highlightKeyword(text, keyword);
  if (parts.length === 1 && !parts[0].match) return text;
  return parts.map((part, index) =>
    part.match ? (
      <mark key={index} className="inbox-highlight">
        {part.text}
      </mark>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}

/** 本地 Blob 下载（D-066）：导出内容只保存在当前设备。 */
function downloadBlob(filename: string, content: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 站内收件箱抽屉（D-063，REQ-20270101-scheduled-tasks；D-065，REQ-20270101-inbox-enhance；
 * D-066，REQ-20270101-inbox-bulk；D-068，REQ-20270101-inbox-filter）：定时任务投递结果的
 * 列表、关键词搜索与高亮、按任务与时间范围筛选、游标分页加载、标为已读、单条/批量删除、
 * 清空收件箱与导出。
 */
export function InboxDrawer({ onClose, onUnreadChange }: InboxDrawerProps) {
  const [items, setItems] = useState<InboxItemSummary[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [appliedFrom, setAppliedFrom] = useState('');
  const [appliedTo, setAppliedTo] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [taskFilter, setTaskFilter] = useState(INBOX_TASK_FILTER_ALL);
  // 高级筛选（任务与时间范围）默认折叠，低频操作不常驻工具条
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [tasks, setTasks] = useState<ScheduledTaskSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reloadKey, setReloadKey] = useState(0);
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;

  const requestClose = useCallback((): void => {
    onClose();
  }, [onClose]);

  // 任务筛选下拉的数据来源：加载失败时仍保留「全部任务 / 来自已删除的任务」
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await memoryRequest<{ tasks: ScheduledTaskSummary[] }>('/api/scheduled-tasks');
        if (!cancelled) setTasks(data.tasks);
      } catch {
        // 仅影响筛选选项，不影响收件箱列表
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelected(new Set());
    (async () => {
      try {
        const data = await memoryRequest<InboxListResponse>(
          `/api/inbox?${buildInboxQuery({
            q: appliedQuery,
            taskId: taskFilter === INBOX_TASK_FILTER_ALL ? undefined : taskFilter,
            from: appliedFrom,
            to: appliedTo,
            limit: INBOX_PAGE_SIZE,
          })}`,
        );
        if (cancelled) return;
        setItems(data.items);
        setNextCursor(data.nextCursor);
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
  }, [appliedQuery, appliedFrom, appliedTo, taskFilter, reloadKey]);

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

  function submitSearch(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const rangeError = validateInboxTimeRange(fromInput, toInput);
    if (rangeError) {
      setFormError(rangeError);
      setNotice(null);
      return;
    }
    setFormError(null);
    setNotice(null);
    const next = queryInput.trim();
    const nextFrom = localTimeToIso(fromInput) ?? '';
    const nextTo = localTimeToIso(toInput) ?? '';
    if (next === appliedQuery && nextFrom === appliedFrom && nextTo === appliedTo) {
      setReloadKey((value) => value + 1);
    } else {
      setAppliedQuery(next);
      setAppliedFrom(nextFrom);
      setAppliedTo(nextTo);
    }
  }

  function clearSearch(): void {
    setNotice(null);
    setFormError(null);
    setQueryInput('');
    setFromInput('');
    setToInput('');
    if (appliedQuery.length > 0) setAppliedQuery('');
    if (appliedFrom.length > 0) setAppliedFrom('');
    if (appliedTo.length > 0) setAppliedTo('');
    if (taskFilter !== INBOX_TASK_FILTER_ALL) {
      setTaskFilter(INBOX_TASK_FILTER_ALL);
    }
  }

  async function loadMore(): Promise<void> {
    if (!nextCursor || loadingMore) return;
    setError(null);
    setLoadingMore(true);
    try {
      const data = await memoryRequest<InboxListResponse>(
        `/api/inbox?${buildInboxQuery({
          q: appliedQuery,
          taskId: taskFilter === INBOX_TASK_FILTER_ALL ? undefined : taskFilter,
          from: appliedFrom,
          to: appliedTo,
          cursor: nextCursor,
          limit: INBOX_PAGE_SIZE,
        })}`,
      );
      setItems((prev) => {
        const seen = new Set(prev.map((row) => row.id));
        return [...prev, ...data.items.filter((row) => !seen.has(row.id))];
      });
      setNextCursor(data.nextCursor);
      setUnreadCount(data.unreadCount);
      onUnreadChangeRef.current?.(data.unreadCount);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoadingMore(false);
    }
  }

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

  async function deleteItem(item: InboxItemSummary): Promise<void> {
    if (!window.confirm('删除这条收件箱内容？删了就找不回来了。')) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await memoryRequest(`/api/inbox/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      if (!item.readAt) {
        setUnreadCount((prev) => {
          const next = Math.max(0, prev - 1);
          onUnreadChangeRef.current?.(next);
          return next;
        });
      }
      setNotice('已删除。');
      // 被删除的正是游标条目时，下一页游标已失效，回到第一页重新加载
      if (nextCursor === item.id) {
        setReloadKey((value) => value + 1);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  function toggleSelect(id: string): void {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id));

  function toggleAll(): void {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(items.map((item) => item.id)));
    }
  }

  async function bulkDelete(): Promise<void> {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    if (!window.confirm(`删除选中的 ${ids.length} 条收件箱内容？删了就找不回来了。`)) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const data = await memoryRequest<{ deleted: number; unreadCount: number }>('/api/inbox/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      const removed = new Set(ids);
      setItems((prev) => prev.filter((row) => !removed.has(row.id)));
      setUnreadCount(data.unreadCount);
      onUnreadChangeRef.current?.(data.unreadCount);
      setSelected(new Set());
      setNotice(`已删除 ${data.deleted} 条。`);
      // 游标条目被删掉时下一页游标失效，回到第一页重新加载
      if (nextCursor && removed.has(nextCursor)) {
        setReloadKey((value) => value + 1);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function clearInbox(): Promise<void> {
    if (!window.confirm('清空收件箱？所有内容删了就找不回来了。')) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await memoryRequest<{ deleted: number; unreadCount: number }>('/api/inbox/clear', { method: 'POST' });
      setItems([]);
      setNextCursor(null);
      setSelected(new Set());
      setUnreadCount(0);
      onUnreadChangeRef.current?.(0);
      setNotice('已清空收件箱。');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function exportInbox(): Promise<void> {
    setError(null);
    setNotice(null);
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (appliedQuery) params.set('q', appliedQuery);
      if (taskFilter !== INBOX_TASK_FILTER_ALL) params.set('taskId', taskFilter);
      if (appliedFrom) params.set('from', appliedFrom);
      if (appliedTo) params.set('to', appliedTo);
      const query = params.toString();
      const data = await memoryRequest<InboxExportResponse>(`/api/inbox/export${query ? `?${query}` : ''}`);
      downloadBlob(
        formatInboxExportName(data.generatedAt),
        JSON.stringify(data, null, 2),
        'application/json;charset=utf-8',
      );
      setNotice(
        data.truncated ? `已导出前 ${data.total} 条收件箱内容（超出上限已截断）。` : `已导出 ${data.total} 条收件箱内容。`,
      );
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setExporting(false);
    }
  }

  const hasFilter =
    appliedQuery.length > 0 ||
    taskFilter !== INBOX_TASK_FILTER_ALL ||
    appliedFrom.length > 0 ||
    appliedTo.length > 0;
  const advancedFilterCount =
    (taskFilter !== INBOX_TASK_FILTER_ALL ? 1 : 0) +
    (appliedFrom.length > 0 ? 1 : 0) +
    (appliedTo.length > 0 ? 1 : 0);
  const emptyText = describeInboxEmpty(hasFilter);
  const inboxEmpty = items.length === 0 && nextCursor === null && !hasFilter;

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
              <form className="mem-filters" onSubmit={submitSearch}>
                <label className="mem-field mem-field--grow">
                  <span>关键词</span>
                  <input
                    className="mem-input"
                    value={queryInput}
                    maxLength={100}
                    placeholder="搜标题或内容"
                    aria-label="搜索收件箱"
                    onChange={(event) => setQueryInput(event.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn--ghost btn--small inbox-filter-toggle"
                  aria-expanded={filtersOpen}
                  aria-controls="inbox-adv-filters"
                  onClick={() => setFiltersOpen((open) => !open)}
                >
                  {advancedFilterCount > 0 ? `筛选（${advancedFilterCount}）` : '筛选'}
                </button>
                <button type="submit" className="btn btn--ghost btn--small inbox-search-btn" disabled={loading}>
                  搜索
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small inbox-clear-btn"
                  onClick={clearSearch}
                  disabled={
                    loading ||
                    (queryInput.length === 0 &&
                      appliedQuery.length === 0 &&
                      fromInput.length === 0 &&
                      toInput.length === 0 &&
                      appliedFrom.length === 0 &&
                      appliedTo.length === 0 &&
                      taskFilter === INBOX_TASK_FILTER_ALL)
                  }
                >
                  清空条件
                </button>
                <div id="inbox-adv-filters" className="inbox-adv-filters" hidden={!filtersOpen}>
                  <label className="mem-field">
                    <span>来自任务</span>
                    <select
                      className="mem-input"
                      value={taskFilter}
                      aria-label="按任务筛选"
                      disabled={loading}
                      onChange={(event) => setTaskFilter(event.target.value)}
                    >
                      <option value={INBOX_TASK_FILTER_ALL}>全部任务</option>
                      <option value={INBOX_TASK_FILTER_NONE}>来自已删除的任务</option>
                      {tasks.map((task) => (
                        <option key={task.id} value={task.id}>
                          {task.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="mem-field">
                    <span>开始时间</span>
                    <input
                      type="datetime-local"
                      className="mem-input"
                      value={fromInput}
                      aria-label="开始时间"
                      onChange={(event) => setFromInput(event.target.value)}
                    />
                  </label>
                  <label className="mem-field">
                    <span>结束时间</span>
                    <input
                      type="datetime-local"
                      className="mem-input"
                      value={toInput}
                      aria-label="结束时间"
                      onChange={(event) => setToInput(event.target.value)}
                    />
                  </label>
                </div>
              </form>
              <div className="inbox-toolbar-actions">
                <p className="mem-hint">{describeUnread(unreadCount)}</p>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  onClick={() => void markAllRead()}
                  disabled={busy || unreadCount === 0}
                >
                  全部标为已读
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small inbox-export-btn"
                  onClick={() => void exportInbox()}
                  disabled={busy || exporting || loading}
                >
                  导出
                </button>
                <button
                  type="button"
                  className="btn btn--danger btn--small inbox-clear-all-btn"
                  onClick={() => void clearInbox()}
                  disabled={busy || loading || inboxEmpty}
                >
                  清空收件箱
                </button>
              </div>
            </div>

            {formError ? (
              <div className="notice notice--error inbox-form-error" role="alert">
                {formError}
              </div>
            ) : null}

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
                <p>{emptyText.title}</p>
                <p className="mem-hint">{emptyText.hint}</p>
              </div>
            ) : (
              <>
                <div className="inbox-select-bar">
                  <label className="inbox-select-all">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      disabled={busy}
                      aria-label="全选已加载的收件箱内容"
                    />
                    <span>全选已加载（{items.length}）</span>
                  </label>
                  {selected.size > 0 ? (
                    <button
                      type="button"
                      className="btn btn--danger btn--small inbox-bulk-delete-btn"
                      onClick={() => void bulkDelete()}
                      disabled={busy}
                    >
                      删除选中（{selected.size}）
                    </button>
                  ) : null}
                </div>
                <ul className="inbox-list">
                  {items.map((item) => {
                    const unread = !item.readAt;
                    return (
                      <li key={item.id} className={`inbox-item${unread ? ' is-unread' : ''}`} data-inbox-id={item.id}>
                        <div className="inbox-item-head">
                          <div className="inbox-item-main">
                            <input
                              type="checkbox"
                              className="inbox-item-check"
                              checked={selected.has(item.id)}
                              onChange={() => toggleSelect(item.id)}
                              disabled={busy}
                              aria-label={`选择：${item.title}`}
                            />
                            <div>
                              <p className="inbox-item-title">{renderHighlighted(item.title, appliedQuery)}</p>
                              <div className="mem-meta">
                                <span className={`mem-chip${unread ? ' mem-chip--accent' : ''}`}>{unread ? '未读' : '已读'}</span>
                                {item.taskName ? <span>来自任务 · {item.taskName}</span> : <span>来自已删除的任务</span>}
                                <span>{formatDateTime(item.createdAt)}</span>
                              </div>
                            </div>
                          </div>
                          <div className="inbox-item-actions">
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
                            <button
                              type="button"
                              className="icon-btn icon-btn--danger"
                              onClick={() => void deleteItem(item)}
                              disabled={busy}
                              aria-label={`删除：${item.title}`}
                            >
                              删除
                            </button>
                          </div>
                        </div>
                        <p className="inbox-content">{renderHighlighted(item.content, appliedQuery)}</p>
                      </li>
                    );
                  })}
                </ul>
                {nextCursor ? (
                  <div className="inbox-more">
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => void loadMore()}
                      disabled={loadingMore}
                    >
                      {loadingMore ? '加载中…' : '加载更多'}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
