'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime } from '@/lib/memory-format';
import type { AgentDetail, ManagedAgent } from '@/lib/manage-types';

interface AgentFormState {
  slug: string;
  name: string;
  emoji: string;
  theme: string;
  identity: string;
  soul: string;
  rules: string;
  sortOrder: string;
  enabled: boolean;
}

const EMPTY_FORM: AgentFormState = {
  slug: '',
  name: '',
  emoji: '',
  theme: '',
  identity: '',
  soul: '',
  rules: '',
  sortOrder: '',
  enabled: true,
};

const SLUG_PATTERN = /^[a-z][a-z0-9_-]*$/;

function validateForm(form: AgentFormState, mode: 'create' | 'edit'): string | null {
  if (mode === 'create') {
    const slug = form.slug.trim();
    if (!slug) return '先给助手起一个英文标识（slug），例如 helper。';
    if (slug.length > 24 || !SLUG_PATTERN.test(slug)) {
      return '英文标识要小写字母开头，1–24 位，只能用字母、数字、下划线和连字符。';
    }
  }
  const name = form.name.trim();
  if (!name) return '助手名称不能为空，写 1–24 个字。';
  if (name.length > 24) return '助手名称最多 24 个字。';
  const emoji = form.emoji.trim();
  if (!emoji) return '给助手选一个 emoji，最多 8 个字符。';
  if (Array.from(emoji).length > 8) return 'emoji 最多 8 个字符。';
  const theme = form.theme.trim();
  if (!theme) return '助手定位不能为空，写 1–200 个字。';
  if (theme.length > 200) return '助手定位最多 200 个字。';
  for (const [label, value] of [
    ['定位', form.identity],
    ['气质', form.soul],
    ['规则', form.rules],
  ] as const) {
    if (value.length > 8000) return `${label}正文最多 8000 个字。`;
  }
  if (form.sortOrder.trim()) {
    const sortOrder = Number(form.sortOrder);
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 1000) {
      return '排序号填 0 到 1000 之间的整数，留空则排到最后。';
    }
  }
  return null;
}

export interface AgentsPanelProps {
  onAgentsRefresh(): Promise<void>;
  onOpenPolicy(agentId: string): void;
}

export function AgentsPanel({ onAgentsRefresh, onOpenPolicy }: AgentsPanelProps) {
  const [agents, setAgents] = useState<ManagedAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editing, setEditing] = useState<AgentDetail | null>(null);
  const [form, setForm] = useState<AgentFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const data = await memoryRequest<{ agents: ManagedAgent[] }>('/api/agents/manage');
        if (cancelled) return;
        setAgents(data.agents);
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

  const openCreate = useCallback((): void => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setNotice(null);
    setFormMode('create');
  }, []);

  async function openEdit(agent: ManagedAgent): Promise<void> {
    setNotice(null);
    setFormError(null);
    try {
      const data = await memoryRequest<{ agent: AgentDetail }>(`/api/agents/${encodeURIComponent(agent.id)}`);
      const detail = data.agent;
      setEditing(detail);
      setForm({
        slug: detail.slug,
        name: detail.name,
        emoji: detail.emoji,
        theme: detail.theme,
        identity: detail.identity,
        soul: detail.soul,
        rules: detail.rules,
        sortOrder: String(detail.sortOrder),
        enabled: detail.enabled,
      });
      setFormMode('edit');
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function submitForm(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!formMode) return;
    const invalid = validateForm(form, formMode);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    const sortOrderText = form.sortOrder.trim();
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      emoji: form.emoji.trim(),
      theme: form.theme.trim(),
      identity: form.identity,
      soul: form.soul,
      rules: form.rules,
      enabled: form.enabled,
    };
    if (sortOrderText) payload.sortOrder = Number(sortOrderText);
    setSaving(true);
    setFormError(null);
    try {
      if (formMode === 'create') {
        await memoryRequest('/api/agents', {
          method: 'POST',
          body: JSON.stringify({ slug: form.slug.trim(), ...payload }),
        });
        setNotice('助手已创建，现在可以在对话中心选到它了。');
      } else if (editing) {
        await memoryRequest(`/api/agents/${encodeURIComponent(editing.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice('助手已保存。');
      }
      setFormMode(null);
      setEditing(null);
      setReloadKey((value) => value + 1);
      await onAgentsRefresh();
    } catch (caught) {
      setFormError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(agent: ManagedAgent): Promise<void> {
    if (agent.isDefault && agent.enabled) return;
    const next = !agent.enabled;
    if (!next) {
      const confirmed = window.confirm(
        `停用「${agent.name}」后，对话中心就不再出现它了；历史会话和记忆都会保留。确定停用吗？`,
      );
      if (!confirmed) return;
    }
    setError(null);
    setNotice(null);
    try {
      await memoryRequest(`/api/agents/${encodeURIComponent(agent.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: next }),
      });
      setNotice(next ? `已启用「${agent.name}」。` : `已停用「${agent.name}」，历史会话和记忆都还在。`);
      setReloadKey((value) => value + 1);
      await onAgentsRefresh();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <div className="memory-panel">
      <div className="mem-toolbar">
        <p className="mem-hint">
          助手是空间里的数据：可以新增、改人格、停用或重新启用。停用不删除，历史会话与记忆都会保留；默认助手不能停用。
        </p>
        <button type="button" className="btn btn--small" onClick={openCreate} disabled={saving}>
          新建助手
        </button>
      </div>

      {notice ? (
        <div className="notice notice--ok" role="status">
          {notice}
        </div>
      ) : null}

      {formMode ? (
        <form className="mem-form" onSubmit={(event) => void submitForm(event)}>
          <div className="mem-form-head">
            <h3>{formMode === 'create' ? '新建助手' : `编辑助手：${editing?.name ?? ''}`}</h3>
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
              <span>英文标识（slug）</span>
              {formMode === 'create' ? (
                <input
                  className="mem-input"
                  value={form.slug}
                  maxLength={24}
                  placeholder="helper"
                  onChange={(event) => setForm((prev) => ({ ...prev, slug: event.target.value }))}
                />
              ) : (
                <input className="mem-input" value={form.slug} readOnly aria-readonly="true" />
              )}
            </label>
            <label className="mem-field">
              <span>名称（1–24 字）</span>
              <input
                className="mem-input"
                value={form.name}
                maxLength={24}
                placeholder="资料小助手"
                onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              />
            </label>
            <label className="mem-field">
              <span>Emoji</span>
              <input
                className="mem-input"
                value={form.emoji}
                maxLength={16}
                placeholder="🧭"
                onChange={(event) => setForm((prev) => ({ ...prev, emoji: event.target.value }))}
              />
            </label>
            <label className="mem-field">
              <span>排序号（0–1000，可留空）</span>
              <input
                className="mem-input"
                type="number"
                min={0}
                max={1000}
                step={1}
                value={form.sortOrder}
                onChange={(event) => setForm((prev) => ({ ...prev, sortOrder: event.target.value }))}
              />
            </label>
          </div>
          <label className="mem-field">
            <span>定位（1–200 字，一句话说清它能帮你做什么）</span>
            <input
              className="mem-input"
              value={form.theme}
              maxLength={200}
              placeholder="靠谱的资料整理助手，帮你把零散记录归档成条目"
              onChange={(event) => setForm((prev) => ({ ...prev, theme: event.target.value }))}
            />
          </label>
          <label className="mem-field">
            <span>身份（identity，≤ 8000 字）</span>
            <textarea
              className="mem-textarea"
              rows={3}
              maxLength={8000}
              value={form.identity}
              onChange={(event) => setForm((prev) => ({ ...prev, identity: event.target.value }))}
            />
          </label>
          <label className="mem-field">
            <span>气质（soul，≤ 8000 字）</span>
            <textarea
              className="mem-textarea"
              rows={4}
              maxLength={8000}
              value={form.soul}
              onChange={(event) => setForm((prev) => ({ ...prev, soul: event.target.value }))}
            />
          </label>
          <label className="mem-field">
            <span>规则（rules，≤ 8000 字）</span>
            <textarea
              className="mem-textarea"
              rows={3}
              maxLength={8000}
              value={form.rules}
              onChange={(event) => setForm((prev) => ({ ...prev, rules: event.target.value }))}
            />
          </label>
          <label className="mem-check">
            <input
              type="checkbox"
              checked={form.enabled}
              disabled={editing?.isDefault === true}
              onChange={(event) => setForm((prev) => ({ ...prev, enabled: event.target.checked }))}
            />
            <span>
              启用（出现在对话助手选择器里{editing?.isDefault ? '；默认助手不能停用' : ''}）
            </span>
          </label>
          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : formMode === 'create' ? '创建助手' : '保存助手'}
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
        <p className="mem-empty">正在加载助手列表…</p>
      ) : agents.length === 0 ? (
        <div className="mem-empty">
          <p>还没有助手。</p>
          <button type="button" className="btn btn--ghost btn--small" onClick={openCreate}>
            新建助手
          </button>
        </div>
      ) : (
        <ul className="mem-list">
          {agents.map((agent) => (
            <li key={agent.id} className="mem-item" data-agent-slug={agent.slug}>
              <div className="mem-item-head">
                <div>
                  <p className="mem-item-title">
                    {agent.emoji} {agent.name}
                  </p>
                  <div className="mem-meta">
                    {agent.isDefault ? <span className="mem-chip mem-chip--accent">默认助手</span> : null}
                    <span className="mem-chip">{agent.enabled ? '启用' : '已停用'}</span>
                    <span>slug · {agent.slug}</span>
                    <span>排序 {agent.sortOrder}</span>
                    <span>
                      人格 {agent.identityLength}/{agent.soulLength}/{agent.rulesLength} 字
                    </span>
                    <span>更新于 {formatDateTime(agent.updatedAt)}</span>
                  </div>
                </div>
                <span className="mem-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void openEdit(agent)}
                    disabled={saving}
                    aria-label={`编辑助手：${agent.name}`}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => onOpenPolicy(agent.id)}
                    disabled={saving}
                    aria-label={`工具授权：${agent.name}`}
                  >
                    工具授权
                  </button>
                  <button
                    type="button"
                    className={`icon-btn${agent.enabled ? ' icon-btn--danger' : ''}`}
                    onClick={() => void toggleEnabled(agent)}
                    disabled={saving || (agent.isDefault && agent.enabled)}
                    title={agent.isDefault && agent.enabled ? '默认助手不能停用' : undefined}
                    aria-label={`${agent.enabled ? '停用' : '启用'}助手：${agent.name}`}
                  >
                    {agent.enabled ? '停用' : '启用'}
                  </button>
                </span>
              </div>
              <p className="mem-content">{agent.theme}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
