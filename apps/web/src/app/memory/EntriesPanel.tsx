'use client';

import { useEffect, useState } from 'react';
import { deleteMemoryEntryConfirm } from '@/lib/confirm-texts';
import { useConfirm } from '@/components/ConfirmDialog';
import type { FormEvent } from 'react';

import type { AgentSummary } from '@/lib/server-api';
import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime } from '@/lib/memory-format';
import {
  ENTRY_KIND_OPTIONS,
  ENTRY_SOURCE_LABELS,
  ENTRY_STATUS_OPTIONS,
  MEMORY_TOPIC_TAGS,
  agentLabel,
  labelOf,
  type MemoryEntryItem,
} from '@/lib/memory-types';

interface EntryFormState {
  content: string;
  kind: string;
  scope: 'private' | 'shared';
  agentId: string;
  tags: string[];
  status: string;
  confidence: string;
}

interface EntriesPanelProps {
  agents: AgentSummary[];
}

function defaultAgentId(agents: AgentSummary[]): string {
  return (agents.find((agent) => agent.isDefault) ?? agents[0])?.id ?? '';
}

export function EntriesPanel({ agents }: EntriesPanelProps) {
  const [entries, setEntries] = useState<MemoryEntryItem[]>([]);
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [scope, setScope] = useState('all');
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<EntryFormState>(() => emptyForm(agents));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  function emptyForm(list: AgentSummary[]): EntryFormState {
    return {
      content: '',
      kind: 'fact',
      scope: 'shared',
      agentId: defaultAgentId(list),
      tags: [],
      status: 'active',
      confidence: '1',
    };
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (scope !== 'all') params.set('scope', scope);
    if (status) params.set('status', status);
    if (kind) params.set('kind', kind);
    if (appliedKeyword.trim()) params.set('q', appliedKeyword.trim());
    const query = params.toString();
    (async () => {
      try {
        const data = await memoryRequest<{ entries: MemoryEntryItem[] }>(
          `/api/memory/entries${query ? `?${query}` : ''}`,
        );
        if (cancelled) return;
        setEntries(data.entries);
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
  }, [scope, status, kind, appliedKeyword, reloadKey]);

  function applyFilters(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setAppliedKeyword(keyword);
  }

  function resetFilters(): void {
    setScope('all');
    setStatus('');
    setKind('');
    setKeyword('');
    setAppliedKeyword('');
  }

  function openCreate(): void {
    setEditingId(null);
    setForm(emptyForm(agents));
    setFormError(null);
    setFormMode('create');
  }

  function openEdit(entry: MemoryEntryItem): void {
    setEditingId(entry.id);
    setForm({
      content: entry.content,
      kind: entry.kind,
      scope: entry.privacyTier === 'shared' ? 'shared' : 'private',
      agentId: entry.agentId ?? defaultAgentId(agents),
      tags: entry.tags,
      status: entry.status,
      confidence: String(entry.confidence),
    });
    setFormError(null);
    setFormMode('edit');
  }

  function toggleTag(tag: string): void {
    setForm((prev) => ({
      ...prev,
      tags: prev.tags.includes(tag) ? prev.tags.filter((item) => item !== tag) : [...prev.tags, tag],
    }));
  }

  async function submitForm(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const content = form.content.trim();
    if (content.length < 1 || content.length > 1000) {
      setFormError('这条记忆需要 1–1000 个字。');
      return;
    }
    const confidence = Number(form.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      setFormError('置信度填 0 到 1 之间的数字。');
      return;
    }
    if (formMode === 'create' && form.scope === 'private' && !form.agentId) {
      setFormError('私有记忆需要选一个助手。');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (formMode === 'create') {
        const body: Record<string, unknown> = {
          kind: form.kind,
          content,
          tags: form.tags,
          confidence,
        };
        if (form.scope === 'private') body.agentId = form.agentId;
        await memoryRequest('/api/memory/entries', { method: 'POST', body: JSON.stringify(body) });
      } else if (editingId) {
        await memoryRequest(`/api/memory/entries/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            content,
            kind: form.kind,
            tags: form.tags,
            status: form.status,
            confidence,
          }),
        });
      }
      setFormMode(null);
      setEditingId(null);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setFormError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  async function deleteEntry(entry: MemoryEntryItem): Promise<void> {
    if (!(await confirm(deleteMemoryEntryConfirm()))) return;
    setError(null);
    try {
      await memoryRequest(`/api/memory/entries/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
      if (editingId === entry.id) {
        setFormMode(null);
        setEditingId(null);
      }
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <div className="memory-panel">
      <div className="mem-toolbar">
        <form className="mem-filters" onSubmit={applyFilters}>
          <label className="mem-field">
            <span>范围</span>
            <select className="mem-select" value={scope} onChange={(event) => setScope(event.target.value)}>
              <option value="all">全部</option>
              <option value="private">助手私有</option>
              <option value="shared">共享</option>
            </select>
          </label>
          <label className="mem-field">
            <span>状态</span>
            <select className="mem-select" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">全部</option>
              {ENTRY_STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="mem-field">
            <span>类型</span>
            <select className="mem-select" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="">全部</option>
              {ENTRY_KIND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="mem-field mem-field--grow">
            <span>关键词</span>
            <input
              className="mem-input"
              value={keyword}
              maxLength={100}
              placeholder="搜内容或标签"
              onChange={(event) => setKeyword(event.target.value)}
            />
          </label>
          <button type="submit" className="btn btn--ghost btn--small">
            筛选
          </button>
          <button type="button" className="btn btn--ghost btn--small" onClick={resetFilters}>
            清空条件
          </button>
        </form>
        <button type="button" className="btn btn--small" onClick={openCreate} disabled={saving}>
          新建记忆
        </button>
      </div>

      {formMode ? (
        <form className="mem-form" onSubmit={(event) => void submitForm(event)}>
          <div className="mem-form-head">
            <h3>{formMode === 'create' ? '新建记忆' : '编辑记忆'}</h3>
            <button type="button" className="icon-btn" onClick={() => setFormMode(null)}>
              收起
            </button>
          </div>
          {formError ? (
            <div className="notice notice--error" role="alert">
              {formError}
            </div>
          ) : null}
          <label className="mem-field">
            <span>内容（1–1000 字）</span>
            <textarea
              className="mem-textarea"
              rows={3}
              maxLength={1000}
              value={form.content}
              onChange={(event) => setForm((prev) => ({ ...prev, content: event.target.value }))}
            />
          </label>
          <div className="mem-form-row">
            <label className="mem-field">
              <span>类型</span>
              <select
                className="mem-select"
                value={form.kind}
                onChange={(event) => setForm((prev) => ({ ...prev, kind: event.target.value }))}
              >
                {ENTRY_KIND_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {formMode === 'create' ? (
              <label className="mem-field">
                <span>范围</span>
                <select
                  className="mem-select"
                  value={form.scope}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, scope: event.target.value as 'private' | 'shared' }))
                  }
                >
                  <option value="shared">共享（所有助手可见）</option>
                  <option value="private">助手私有</option>
                </select>
              </label>
            ) : (
              <label className="mem-field">
                <span>状态</span>
                <select
                  className="mem-select"
                  value={form.status}
                  onChange={(event) => setForm((prev) => ({ ...prev, status: event.target.value }))}
                >
                  {ENTRY_STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {formMode === 'create' && form.scope === 'private' ? (
              <label className="mem-field">
                <span>助手</span>
                <select
                  className="mem-select"
                  value={form.agentId}
                  onChange={(event) => setForm((prev) => ({ ...prev, agentId: event.target.value }))}
                >
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.emoji} {agent.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="mem-field">
              <span>置信度（0–1）</span>
              <input
                className="mem-input"
                type="number"
                min={0}
                max={1}
                step={0.1}
                value={form.confidence}
                onChange={(event) => setForm((prev) => ({ ...prev, confidence: event.target.value }))}
              />
            </label>
          </div>
          <fieldset className="mem-fieldset">
            <legend>主题标签</legend>
            <div className="mem-checkboxes">
              {MEMORY_TOPIC_TAGS.map((tag) => (
                <label key={tag} className="mem-check">
                  <input
                    type="checkbox"
                    checked={form.tags.includes(tag)}
                    onChange={() => toggleTag(tag)}
                  />
                  <span>{tag}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : '保存记忆'}
            </button>
            <button type="button" className="btn btn--ghost btn--small" onClick={() => setFormMode(null)}>
              取消
            </button>
          </div>
        </form>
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
        <p className="mem-empty">正在加载记忆条目…</p>
      ) : entries.length === 0 ? (
        <div className="mem-empty">
          <p>还没有符合条件的记忆条目。</p>
          <button type="button" className="btn btn--ghost btn--small" onClick={openCreate}>
            新建记忆
          </button>
        </div>
      ) : (
        <ul className="mem-list">
          {entries.map((entry) => (
            <li key={entry.id} className="mem-item">
              <div className="mem-item-head">
                <div className="mem-meta">
                  <span className="mem-chip mem-chip--accent">
                    {entry.privacyTier === 'shared' ? '共享' : agentLabel(agents, entry.agentId)}
                  </span>
                  <span className="mem-chip">{labelOf(ENTRY_KIND_OPTIONS, entry.kind)}</span>
                  <span className="mem-chip">{labelOf(ENTRY_STATUS_OPTIONS, entry.status)}</span>
                  {entry.tags.map((tag) => (
                    <span key={tag} className="mem-chip">
                      #{tag}
                    </span>
                  ))}
                  <span>{ENTRY_SOURCE_LABELS[entry.source] ?? entry.source}</span>
                  <span>置信度 {entry.confidence}</span>
                  <span>{formatDateTime(entry.updatedAt)}</span>
                </div>
                <span className="mem-actions">
                  <button type="button" className="icon-btn" onClick={() => openEdit(entry)} disabled={saving}>
                    编辑
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    onClick={() => void deleteEntry(entry)}
                    disabled={saving}
                    aria-label={`删除记忆：${entry.content.slice(0, 20)}`}
                  >
                    删除
                  </button>
                </span>
              </div>
              <p className="mem-content">{entry.content}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
