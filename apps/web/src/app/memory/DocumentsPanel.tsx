'use client';

import { useEffect, useState } from 'react';
import { deleteMemoryDocumentConfirm } from '@/lib/confirm-texts';
import { useConfirm } from '@/components/ConfirmDialog';
import type { FormEvent } from 'react';

import type { AgentSummary } from '@/lib/server-api';
import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime, previewText } from '@/lib/memory-format';
import {
  DOCUMENT_KIND_OPTIONS,
  agentLabel,
  labelOf,
  type MemoryDocumentItem,
} from '@/lib/memory-types';

interface DocumentFormState {
  title: string;
  kind: string;
  agentId: string;
  content: string;
}

interface DocumentsPanelProps {
  agents: AgentSummary[];
}

function defaultAgentId(agents: AgentSummary[]): string {
  return (agents.find((agent) => agent.isDefault) ?? agents[0])?.id ?? '';
}

export function DocumentsPanel({ agents }: DocumentsPanelProps) {
  const [documents, setDocuments] = useState<MemoryDocumentItem[]>([]);
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [kind, setKind] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<DocumentFormState>(() => emptyForm(agents));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  function emptyForm(list: AgentSummary[]): DocumentFormState {
    return { title: '', kind: 'memory', agentId: defaultAgentId(list), content: '' };
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (kind) params.set('kind', kind);
    if (agentFilter) params.set('agentId', agentFilter);
    const query = params.toString();
    (async () => {
      try {
        const data = await memoryRequest<{ documents: MemoryDocumentItem[] }>(
          `/api/memory/documents${query ? `?${query}` : ''}`,
        );
        if (cancelled) return;
        setDocuments(data.documents);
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
  }, [kind, agentFilter, reloadKey]);

  function openCreate(): void {
    setEditingId(null);
    setForm(emptyForm(agents));
    setFormError(null);
    setFormMode('create');
  }

  function openEdit(document: MemoryDocumentItem): void {
    setEditingId(document.id);
    setForm({
      title: document.title,
      kind: document.kind,
      agentId: document.agentId ?? defaultAgentId(agents),
      content: document.content,
    });
    setFormError(null);
    setFormMode('edit');
  }

  async function submitForm(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const title = form.title.trim();
    if (title.length < 1 || title.length > 120) {
      setFormError('标题需要 1–120 个字。');
      return;
    }
    const content = form.content.trim();
    if (content.length < 1 || content.length > 20000) {
      setFormError('正文需要 1–20000 个字。');
      return;
    }
    if (formMode === 'create' && form.kind === 'memory' && !form.agentId) {
      setFormError('长期记忆需要选一个助手。');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (formMode === 'create') {
        const body: Record<string, unknown> = { title, kind: form.kind, content };
        if (form.kind === 'memory') body.agentId = form.agentId;
        await memoryRequest('/api/memory/documents', { method: 'POST', body: JSON.stringify(body) });
      } else if (editingId) {
        await memoryRequest(`/api/memory/documents/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ title, content }),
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

  async function deleteDocument(document: MemoryDocumentItem): Promise<void> {
    if (!(await confirm(deleteMemoryDocumentConfirm(document.title)))) return;
    setError(null);
    try {
      await memoryRequest(`/api/memory/documents/${encodeURIComponent(document.id)}`, { method: 'DELETE' });
      if (editingId === document.id) {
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
        <div className="mem-filters">
          <label className="mem-field">
            <span>类型</span>
            <select className="mem-select" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="">全部</option>
              {DOCUMENT_KIND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="mem-field">
            <span>助手</span>
            <select
              className="mem-select"
              value={agentFilter}
              onChange={(event) => setAgentFilter(event.target.value)}
            >
              <option value="">全部助手</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.emoji} {agent.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button type="button" className="btn btn--small" onClick={openCreate} disabled={saving}>
          新建文档
        </button>
      </div>

      {formMode ? (
        <form className="mem-form" onSubmit={(event) => void submitForm(event)}>
          <div className="mem-form-head">
            <h3>{formMode === 'create' ? '新建记忆文档' : '编辑记忆文档'}</h3>
            <button type="button" className="icon-btn" onClick={() => setFormMode(null)}>
              收起
            </button>
          </div>
          {formError ? (
            <div className="notice notice--error" role="alert">
              {formError}
            </div>
          ) : null}
          <div className="mem-form-row">
            <label className="mem-field">
              <span>标题（1–120 字）</span>
              <input
                className="mem-input"
                maxLength={120}
                value={form.title}
                onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
              />
            </label>
            {formMode === 'create' ? (
              <>
                <label className="mem-field">
                  <span>类型</span>
                  <select
                    className="mem-select"
                    value={form.kind}
                    onChange={(event) => setForm((prev) => ({ ...prev, kind: event.target.value }))}
                  >
                    {DOCUMENT_KIND_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                {form.kind === 'memory' ? (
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
              </>
            ) : null}
          </div>
          <label className="mem-field">
            <span>正文（1–20000 字）</span>
            <textarea
              className="mem-textarea"
              rows={10}
              maxLength={20000}
              value={form.content}
              onChange={(event) => setForm((prev) => ({ ...prev, content: event.target.value }))}
            />
          </label>
          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : '保存文档'}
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
        <p className="mem-empty">正在加载记忆文档…</p>
      ) : documents.length === 0 ? (
        <div className="mem-empty">
          <p>还没有符合条件的记忆文档。</p>
          <button type="button" className="btn btn--ghost btn--small" onClick={openCreate}>
            新建文档
          </button>
        </div>
      ) : (
        <ul className="mem-list">
          {documents.map((document) => (
            <li key={document.id} className="mem-item">
              <div className="mem-item-head">
                <div>
                  <h3 className="mem-item-title">{document.title}</h3>
                  <div className="mem-meta">
                    <span className="mem-chip mem-chip--accent">
                      {document.kind === 'shared' ? '共享记忆' : agentLabel(agents, document.agentId)}
                    </span>
                    <span className="mem-chip">{labelOf(DOCUMENT_KIND_OPTIONS, document.kind)}</span>
                    {document.sourceKey ? <span className="mem-source-key">{document.sourceKey}</span> : null}
                    <span>{formatDateTime(document.updatedAt)}</span>
                  </div>
                </div>
                <span className="mem-actions">
                  <button type="button" className="icon-btn" onClick={() => openEdit(document)} disabled={saving}>
                    编辑
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    onClick={() => void deleteDocument(document)}
                    disabled={saving}
                    aria-label={`删除记忆文档：${document.title}`}
                  >
                    删除
                  </button>
                </span>
              </div>
              <p className="mem-content">{previewText(document.content, 400)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
