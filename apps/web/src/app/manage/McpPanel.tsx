'use client';

import { useEffect, useState } from 'react';
import { deleteMcpServerConfirm } from '@/lib/confirm-texts';
import { useConfirm } from '@/components/ConfirmDialog';
import type { FormEvent } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime } from '@/lib/memory-format';
import type { McpProbeResponse, McpProbeTool, McpServerItem } from '@/lib/manage-types';

const NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;

interface McpFormState {
  name: string;
  url: string;
  token: string;
  enabled: boolean;
  clearToken: boolean;
}

const EMPTY_FORM: McpFormState = { name: '', url: '', token: '', enabled: true, clearToken: false };

function validateForm(form: McpFormState): string | null {
  const name = form.name.trim();
  if (!name) return '先给 MCP 服务起个名字，例如 docs。';
  if (name.length > 24 || !NAME_PATTERN.test(name)) {
    return '服务名要小写字母开头，1–24 位，只能用字母、数字、下划线和连字符。';
  }
  const url = form.url.trim();
  if (!url) return 'MCP 服务地址不能为空。';
  if (url.length > 500) return 'MCP 服务地址最多 500 个字符。';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'MCP 服务地址只支持 http:// 或 https:// 开头。';
    }
    if (parsed.username || parsed.password) return 'MCP 服务地址里不要带用户名和密码，令牌请填在令牌栏。';
    if (parsed.hash) return 'MCP 服务地址里不要带 # 片段。';
  } catch {
    return 'MCP 服务地址格式不对，检查一下再填。';
  }
  const token = form.token.trim();
  if (token.length > 2000) return '令牌最多 2000 个字符。';
  return null;
}

interface ProbeState {
  loading: boolean;
  tools?: McpProbeTool[];
  error?: string;
}

export interface McpPanelProps {
  mcpEnabled: boolean | null;
}

export function McpPanel({ mcpEnabled }: McpPanelProps) {
  const [servers, setServers] = useState<McpServerItem[]>([]);
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editing, setEditing] = useState<McpServerItem | null>(null);
  const [form, setForm] = useState<McpFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [probe, setProbe] = useState<Record<string, ProbeState>>({});

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const data = await memoryRequest<McpServerItem[]>('/api/mcp-servers');
        if (cancelled) return;
        setServers(Array.isArray(data) ? data : []);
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

  function openCreate(): void {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setNotice(null);
    setFormMode('create');
  }

  function openEdit(server: McpServerItem): void {
    setEditing(server);
    setForm({ name: server.name, url: server.url, token: '', enabled: server.enabled, clearToken: false });
    setFormError(null);
    setNotice(null);
    setFormMode('edit');
  }

  async function submitForm(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!formMode) return;
    const invalid = validateForm(form);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    const token = form.token.trim();
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      url: form.url.trim(),
      enabled: form.enabled,
    };
    if (formMode === 'create') {
      if (token) payload.token = token;
    } else if (form.clearToken) {
      payload.token = null;
    } else if (token) {
      payload.token = token;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (formMode === 'create') {
        await memoryRequest('/api/mcp-servers', { method: 'POST', body: JSON.stringify(payload) });
        setNotice('MCP 服务已保存。令牌只写不读，保存后不会再显示。');
      } else if (editing) {
        await memoryRequest(`/api/mcp-servers/${encodeURIComponent(editing.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice('MCP 服务已保存。');
      }
      setFormMode(null);
      setEditing(null);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setFormError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(server: McpServerItem): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      await memoryRequest(`/api/mcp-servers/${encodeURIComponent(server.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !server.enabled }),
      });
      setNotice(server.enabled ? `已停用「${server.name}」。` : `已启用「${server.name}」。`);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function deleteServer(server: McpServerItem): Promise<void> {
    if (!(await confirm(deleteMcpServerConfirm(server.name)))) return;
    setError(null);
    setNotice(null);
    try {
      await memoryRequest(`/api/mcp-servers/${encodeURIComponent(server.id)}`, { method: 'DELETE' });
      if (editing?.id === server.id) {
        setFormMode(null);
        setEditing(null);
      }
      setProbe((prev) => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
      setNotice(`已删除「${server.name}」。`);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function probeServer(server: McpServerItem): Promise<void> {
    setProbe((prev) => ({ ...prev, [server.id]: { loading: true } }));
    try {
      const data = await memoryRequest<McpProbeResponse>(`/api/mcp-servers/${encodeURIComponent(server.id)}/tools`);
      setProbe((prev) => ({ ...prev, [server.id]: { loading: false, tools: data.tools } }));
    } catch (caught) {
      setProbe((prev) => ({ ...prev, [server.id]: { loading: false, error: errorMessage(caught) } }));
    }
  }

  return (
    <div className="memory-panel">
      <div className="mem-toolbar">
        <p className="mem-hint">
          远程 MCP 服务提供的外部工具一律按写入类处理：需要先在「工具授权」里为助手勾选，每次调用前还会先请你确认。令牌只写不读，保存后不会再显示。
        </p>
        <button type="button" className="btn btn--small" onClick={openCreate} disabled={saving}>
          新建 MCP 服务
        </button>
      </div>

      {mcpEnabled === false ? (
        <div className="notice" role="status">
          当前部署还没开启外部工具（MCP），这里配置的服务会先保存，等部署者开启后才会参与对话。
        </div>
      ) : null}

      {notice ? (
        <div className="notice notice--ok" role="status">
          {notice}
        </div>
      ) : null}

      {formMode ? (
        <form className="mem-form" onSubmit={(event) => void submitForm(event)}>
          <div className="mem-form-head">
            <h3>{formMode === 'create' ? '新建 MCP 服务' : `编辑 MCP 服务：${editing?.name ?? ''}`}</h3>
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
              <span>服务名（1–24，小写字母开头，会成为工具名前缀）</span>
              <input
                className="mem-input"
                value={form.name}
                maxLength={24}
                placeholder="docs"
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </label>
            <label className="mem-field mem-field--grow">
              <span>服务地址（http:// 或 https://）</span>
              <input
                className="mem-input"
                value={form.url}
                maxLength={500}
                placeholder="https://example.com/mcp"
                onChange={(event) => setForm({ ...form, url: event.target.value })}
              />
            </label>
          </div>
          <label className="mem-field">
            <span>
              {formMode === 'create'
                ? '访问令牌（可选，只写不读）'
                : editing?.hasToken
                  ? '新令牌（留空保持原令牌）'
                  : '访问令牌（可选，只写不读）'}
            </span>
            <input
              className="mem-input"
              type="password"
              autoComplete="off"
              value={form.token}
              maxLength={2000}
              placeholder={formMode === 'edit' && editing?.hasToken ? '留空保持原令牌' : '没有令牌可以不填'}
              onChange={(event) => setForm({ ...form, token: event.target.value })}
            />
          </label>
          <label className="mem-check">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
            />
            <span>启用（参与外部工具发现与调用）</span>
          </label>
          {formMode === 'edit' && editing?.hasToken ? (
            <label className="mem-check">
              <input
                type="checkbox"
                checked={form.clearToken}
                onChange={(event) => setForm({ ...form, clearToken: event.target.checked, token: '' })}
              />
              <span>清除已保存的令牌（保存后不再带认证头）</span>
            </label>
          ) : null}
          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : formMode === 'create' ? '创建 MCP 服务' : '保存 MCP 服务'}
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
        <p className="mem-empty">正在加载 MCP 服务…</p>
      ) : servers.length === 0 ? (
        <div className="mem-empty">
          <p>还没有配置 MCP 服务。</p>
          <button type="button" className="btn btn--ghost btn--small" onClick={openCreate}>
            新建 MCP 服务
          </button>
        </div>
      ) : (
        <ul className="mem-list">
          {servers.map((server) => {
            const state = probe[server.id];
            return (
              <li key={server.id} className="mem-item" data-mcp-name={server.name}>
                <div className="mem-item-head">
                  <div>
                    <p className="mem-item-title">{server.name}</p>
                    <div className="mem-meta">
                      <span className="mem-chip">{server.enabled ? '启用' : '已停用'}</span>
                      <span className="mem-chip">{server.hasToken ? '已保存令牌' : '无令牌'}</span>
                      <span>更新于 {formatDateTime(server.updatedAt)}</span>
                    </div>
                  </div>
                  <span className="mem-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void probeServer(server)}
                      disabled={state?.loading}
                      aria-label={`探测工具：${server.name}`}
                    >
                      {state?.loading ? '探测中…' : '探测工具'}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => openEdit(server)}
                      disabled={saving}
                      aria-label={`编辑 MCP 服务：${server.name}`}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void toggleEnabled(server)}
                      disabled={saving}
                      aria-label={`${server.enabled ? '停用' : '启用'} MCP 服务：${server.name}`}
                    >
                      {server.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--danger"
                      onClick={() => void deleteServer(server)}
                      disabled={saving}
                      aria-label={`删除 MCP 服务：${server.name}`}
                    >
                      删除
                    </button>
                  </span>
                </div>
                <p className="mem-content manage-mcp-url">{server.url}</p>
                {state && !state.loading && state.error ? (
                  <div className="notice notice--error" role="alert">
                    {state.error}
                  </div>
                ) : null}
                {state && state.tools ? (
                  state.tools.length === 0 ? (
                    <p className="mem-hint">这个服务没有返回任何工具。</p>
                  ) : (
                    <ul className="manage-probe-list">
                      {state.tools.map((tool) => (
                        <li key={tool.name} className="manage-probe-item">
                          <span className="manage-tool-name">{tool.name}</span>
                          <span className="manage-tool-meta">远程名 {tool.remoteName} · 写入（需确认）</span>
                          <p className="manage-tool-desc">{tool.description}</p>
                        </li>
                      ))}
                    </ul>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
