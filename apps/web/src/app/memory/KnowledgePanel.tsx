'use client';

import { useEffect, useState } from 'react';
import { deleteKnowledgePageConfirm } from '@/lib/confirm-texts';
import { useConfirm } from '@/components/ConfirmDialog';
import type { FormEvent } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime, previewText, splitTags } from '@/lib/memory-format';
import {
  KNOWLEDGE_STATUS_OPTIONS,
  KNOWLEDGE_TYPE_OPTIONS,
  labelOf,
  type KnowledgePageItem,
} from '@/lib/memory-types';

interface KnowledgeFormState {
  pageType: string;
  status: string;
  title: string;
  tagsText: string;
  sourceIdsText: string;
  body: string;
}

function emptyForm(): KnowledgeFormState {
  return { pageType: 'concept', status: 'active', title: '', tagsText: '', sourceIdsText: '', body: '' };
}

export function KnowledgePanel() {
  const [pages, setPages] = useState<KnowledgePageItem[]>([]);
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [pageType, setPageType] = useState('');
  const [status, setStatus] = useState('');
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<KnowledgeFormState>(() => emptyForm());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (pageType) params.set('pageType', pageType);
    if (status) params.set('status', status);
    if (appliedKeyword.trim()) params.set('q', appliedKeyword.trim());
    const query = params.toString();
    (async () => {
      try {
        const data = await memoryRequest<{ pages: KnowledgePageItem[] }>(
          `/api/memory/knowledge-pages${query ? `?${query}` : ''}`,
        );
        if (cancelled) return;
        setPages(data.pages);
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
  }, [pageType, status, appliedKeyword, reloadKey]);

  function applyFilters(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setAppliedKeyword(keyword);
  }

  function resetFilters(): void {
    setPageType('');
    setStatus('');
    setKeyword('');
    setAppliedKeyword('');
  }

  function openCreate(): void {
    setEditingId(null);
    setForm(emptyForm());
    setFormError(null);
    setFormMode('create');
  }

  function openEdit(page: KnowledgePageItem): void {
    setEditingId(page.id);
    setForm({
      pageType: page.pageType,
      status: page.status,
      title: page.title,
      tagsText: page.tags.join('，'),
      sourceIdsText: page.sourceIds.join('，'),
      body: page.body,
    });
    setFormError(null);
    setFormMode('edit');
  }

  async function submitForm(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const title = form.title.trim();
    if (title.length < 1 || title.length > 200) {
      setFormError('标题需要 1–200 个字。');
      return;
    }
    const body = form.body.trim();
    if (body.length < 1 || body.length > 500000) {
      setFormError('正文需要 1–500000 个字。');
      return;
    }
    const tags = splitTags(form.tagsText);
    if (tags.length > 32 || tags.some((tag) => tag.length > 32)) {
      setFormError('标签最多 32 个，每个不超过 32 个字。');
      return;
    }
    const sourceIds = splitTags(form.sourceIdsText);
    if (sourceIds.length > 100 || sourceIds.some((id) => id.length > 200)) {
      setFormError('来源引用最多 100 个，每个不超过 200 个字。');
      return;
    }
    const payload = {
      pageType: form.pageType,
      status: form.status,
      title,
      tags,
      sourceIds,
      body,
    };
    setSaving(true);
    setFormError(null);
    try {
      if (formMode === 'create') {
        await memoryRequest('/api/memory/knowledge-pages', { method: 'POST', body: JSON.stringify(payload) });
      } else if (editingId) {
        await memoryRequest(`/api/memory/knowledge-pages/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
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

  async function deletePage(page: KnowledgePageItem): Promise<void> {
    if (!(await confirm(deleteKnowledgePageConfirm(page.title)))) return;
    setError(null);
    try {
      await memoryRequest(`/api/memory/knowledge-pages/${encodeURIComponent(page.id)}`, { method: 'DELETE' });
      if (editingId === page.id) {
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
            <span>页面类型</span>
            <select className="mem-select" value={pageType} onChange={(event) => setPageType(event.target.value)}>
              <option value="">全部</option>
              {KNOWLEDGE_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="mem-field">
            <span>状态</span>
            <select className="mem-select" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">全部</option>
              {KNOWLEDGE_STATUS_OPTIONS.map((option) => (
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
              placeholder="搜标题、正文或标签"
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
          新建知识页
        </button>
      </div>

      {formMode ? (
        <form className="mem-form" onSubmit={(event) => void submitForm(event)}>
          <div className="mem-form-head">
            <h3>{formMode === 'create' ? '新建知识页' : '编辑知识页'}</h3>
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
              <span>页面类型</span>
              <select
                className="mem-select"
                value={form.pageType}
                onChange={(event) => setForm((prev) => ({ ...prev, pageType: event.target.value }))}
              >
                {KNOWLEDGE_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="mem-field">
              <span>状态</span>
              <select
                className="mem-select"
                value={form.status}
                onChange={(event) => setForm((prev) => ({ ...prev, status: event.target.value }))}
              >
                {KNOWLEDGE_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="mem-field mem-field--grow">
              <span>标题（1–200 字）</span>
              <input
                className="mem-input"
                maxLength={200}
                value={form.title}
                onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
              />
            </label>
          </div>
          <div className="mem-form-row">
            <label className="mem-field">
              <span>标签（逗号分隔，最多 32 个）</span>
              <input
                className="mem-input"
                value={form.tagsText}
                placeholder="例如：健康，资料"
                onChange={(event) => setForm((prev) => ({ ...prev, tagsText: event.target.value }))}
              />
            </label>
            <label className="mem-field">
              <span>来源引用（逗号分隔，最多 100 个）</span>
              <input
                className="mem-input"
                value={form.sourceIdsText}
                placeholder="例如：source.sleep"
                onChange={(event) => setForm((prev) => ({ ...prev, sourceIdsText: event.target.value }))}
              />
            </label>
          </div>
          <label className="mem-field">
            <span>正文（1–500000 字）</span>
            <textarea
              className="mem-textarea"
              rows={10}
              value={form.body}
              onChange={(event) => setForm((prev) => ({ ...prev, body: event.target.value }))}
            />
          </label>
          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : '保存知识页'}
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
        <p className="mem-empty">正在加载知识库页面…</p>
      ) : pages.length === 0 ? (
        <div className="mem-empty">
          <p>还没有符合条件的知识库页面。</p>
          <button type="button" className="btn btn--ghost btn--small" onClick={openCreate}>
            新建知识页
          </button>
        </div>
      ) : (
        <ul className="mem-list">
          {pages.map((page) => (
            <li key={page.id} className="mem-item">
              <div className="mem-item-head">
                <div>
                  <h3 className="mem-item-title">{page.title}</h3>
                  <div className="mem-meta">
                    <span className="mem-chip mem-chip--accent">
                      {labelOf(KNOWLEDGE_TYPE_OPTIONS, page.pageType)}
                    </span>
                    <span className="mem-chip">{labelOf(KNOWLEDGE_STATUS_OPTIONS, page.status)}</span>
                    {page.tags.map((tag) => (
                      <span key={tag} className="mem-chip">
                        #{tag}
                      </span>
                    ))}
                    {page.sourceIds.map((sourceId) => (
                      <span key={sourceId} className="mem-source-key">
                        {sourceId}
                      </span>
                    ))}
                    <span>{formatDateTime(page.updatedAt)}</span>
                  </div>
                </div>
                <span className="mem-actions">
                  <button type="button" className="icon-btn" onClick={() => openEdit(page)} disabled={saving}>
                    编辑
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    onClick={() => void deletePage(page)}
                    disabled={saving}
                    aria-label={`删除知识页：${page.title}`}
                  >
                    删除
                  </button>
                </span>
              </div>
              <p className="mem-content">{previewText(page.body, 400)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
