'use client';

import { useEffect, useState } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import {
  TOOL_KIND_LABELS,
  buildPolicyPayload,
  defaultAllowedNames,
  initialSelectedTools,
  isCustomPolicy,
  type ManagedAgent,
  type ToolCatalog,
  type ToolPolicyResponse,
} from '@/lib/manage-types';

export interface ToolPolicyPanelProps {
  focusAgentId?: string | null;
  focusSeq?: number;
}

export function ToolPolicyPanel({ focusAgentId = null, focusSeq = 0 }: ToolPolicyPanelProps) {
  const [agents, setAgents] = useState<ManagedAgent[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [catalog, setCatalog] = useState<ToolCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogKey, setCatalogKey] = useState(0);
  const [policyResponse, setPolicyResponse] = useState<ToolPolicyResponse | null>(null);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyKey, setPolicyKey] = useState(0);
  const [mode, setMode] = useState<'default' | 'custom'>('default');
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // 助手列表（含停用，便于给已停用助手调整授权）
  useEffect(() => {
    let cancelled = false;
    setAgentsLoading(true);
    setAgentsError(null);
    (async () => {
      try {
        const data = await memoryRequest<{ agents: ManagedAgent[] }>('/api/agents/manage');
        if (cancelled) return;
        setAgents(data.agents);
        setAgentsLoading(false);
      } catch (caught) {
        if (cancelled) return;
        setAgentsError(errorMessage(caught));
        setAgentsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 可注册工具清单（内置 + 已启用 MCP 服务的外部工具）
  useEffect(() => {
    let cancelled = false;
    setCatalogError(null);
    (async () => {
      try {
        const data = await memoryRequest<ToolCatalog>('/api/tools/registered');
        if (cancelled) return;
        setCatalog(data);
      } catch (caught) {
        if (cancelled) return;
        setCatalogError(errorMessage(caught));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [catalogKey]);

  // 选择默认助手；或响应从「助手」标签页跳转过来的指定助手
  useEffect(() => {
    if (agents.length === 0) return;
    setSelectedId((prev) => {
      if (focusAgentId && agents.some((agent) => agent.id === focusAgentId)) return focusAgentId;
      if (prev && agents.some((agent) => agent.id === prev)) return prev;
      return (agents.find((agent) => agent.isDefault) ?? agents[0]).id;
    });
  }, [agents, focusAgentId, focusSeq]);

  // 拉取当前助手的策略与生效工具
  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    setPolicyLoading(true);
    setPolicyError(null);
    setNotice(null);
    setActionError(null);
    setPolicyResponse(null);
    (async () => {
      try {
        const data = await memoryRequest<ToolPolicyResponse>(
          `/api/agents/${encodeURIComponent(selectedId)}/tool-policy`,
        );
        if (cancelled) return;
        setPolicyResponse(data);
        setPolicyLoading(false);
      } catch (caught) {
        if (cancelled) return;
        setPolicyResponse(null);
        setPolicyError(errorMessage(caught));
        setPolicyLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, policyKey]);

  // 策略或工具清单更新后重置表单状态（默认策略展示只读可用，自定义按 allow 勾选）
  useEffect(() => {
    if (!catalog || !policyResponse) return;
    const policy = policyResponse.toolPolicy;
    setMode(isCustomPolicy(policy) ? 'custom' : 'default');
    setSelected(initialSelectedTools(catalog.tools, policy, policyResponse.tools));
  }, [catalog, policyResponse]);

  function toggleTool(name: string): void {
    if (mode !== 'custom') return;
    setSelected((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]));
  }

  async function savePolicy(nextMode: 'default' | 'custom' = mode): Promise<void> {
    if (!selectedId) return;
    setSaving(true);
    setNotice(null);
    setActionError(null);
    try {
      const data = await memoryRequest<ToolPolicyResponse>(
        `/api/agents/${encodeURIComponent(selectedId)}/tool-policy`,
        {
          method: 'PATCH',
          body: JSON.stringify(buildPolicyPayload(nextMode, selected)),
        },
      );
      setPolicyResponse(data);
      setNotice(
        nextMode === 'default'
          ? '已恢复默认策略：只读工具可用，写入与外部工具默认拒绝。'
          : `授权已保存，当前助手可用 ${data.tools.length} 个工具。`,
      );
    } catch (caught) {
      setActionError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  const currentAgent = agents.find((agent) => agent.id === selectedId) ?? null;
  const defaultChecked = catalog ? defaultAllowedNames(catalog.tools) : [];
  const checkedNames = mode === 'custom' ? selected : defaultChecked;
  const loading = agentsLoading || (!catalog && !catalogError) || (policyLoading && !policyResponse);

  return (
    <div className="memory-panel">
      <p className="mem-hint">
        按助手决定它能用哪些工具：默认策略下只读工具可用、写入与外部工具默认拒绝；自定义授权下只有勾选的工具可用。写入与外部工具每次调用前仍会先请你确认。
      </p>

      {catalog && !catalog.enabled ? (
        <div className="notice" role="status">
          当前部署还没开启工具调用，这里的授权会先保存，等部署者开启后生效。
        </div>
      ) : null}
      {catalog && catalog.enabled && !catalog.mcpEnabled ? (
        <p className="mem-hint">当前部署还没开启外部工具（MCP），已配置的 MCP 工具不会出现在这里。</p>
      ) : null}

      {agentsError ? (
        <div className="notice notice--error" role="alert">
          {agentsError}
        </div>
      ) : null}
      {catalogError ? (
        <div className="notice notice--error" role="alert">
          工具清单没加载出来：{catalogError}{' '}
          <button type="button" className="icon-btn" onClick={() => setCatalogKey((value) => value + 1)}>
            重试
          </button>
        </div>
      ) : null}

      <div className="mem-filters">
        <label className="mem-field">
          <span>助手</span>
          <select
            className="mem-select"
            value={selectedId}
            onChange={(event) => setSelectedId(event.target.value)}
            disabled={agentsLoading || agents.length === 0}
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.emoji} {agent.name}
                {agent.isDefault ? ' · 默认' : ''}
                {agent.enabled ? '' : '（已停用）'}
              </option>
            ))}
          </select>
        </label>
      </div>

      {notice ? (
        <div className="notice notice--ok" role="status">
          {notice}
        </div>
      ) : null}
      {actionError ? (
        <div className="notice notice--error" role="alert">
          {actionError}
        </div>
      ) : null}

      {agentsLoading || loading ? (
        <p className="mem-empty">正在加载工具授权…</p>
      ) : policyError ? (
        <div className="notice notice--error" role="alert">
          {policyError}{' '}
          <button type="button" className="icon-btn" onClick={() => setPolicyKey((value) => value + 1)}>
            重试
          </button>
        </div>
      ) : !currentAgent || !catalog ? (
        <div className="mem-empty">
          <p>还没有可配置的助手。</p>
        </div>
      ) : (
        <form
          className="mem-form"
          onSubmit={(event) => {
            event.preventDefault();
            void savePolicy();
          }}
        >
          <div className="mem-form-head">
            <h3>
              工具授权：{currentAgent.emoji} {currentAgent.name}
            </h3>
            <span className="mem-hint">当前生效 {policyResponse?.tools.length ?? 0} 个工具</span>
          </div>

          <fieldset className="mem-fieldset">
            <legend>授权方式</legend>
            <div className="mem-checkboxes">
              <label className="mem-check">
                <input
                  type="radio"
                  name="policy-mode"
                  checked={mode === 'default'}
                  disabled={saving}
                  onChange={() => setMode('default')}
                />
                <span>默认策略（只读工具可用，写入与外部工具需显式允许）</span>
              </label>
              <label className="mem-check">
                <input
                  type="radio"
                  name="policy-mode"
                  checked={mode === 'custom'}
                  disabled={saving}
                  onChange={() => {
                    setMode('custom');
                    setSelected([...checkedNames]);
                  }}
                />
                <span>自定义授权（只勾选的工具可用）</span>
              </label>
            </div>
          </fieldset>

          <fieldset className="mem-fieldset">
            <legend>可用工具（{mode === 'default' ? '默认策略下按只读/写入区分，不可单独勾选' : '勾选即允许'}）</legend>
            <div className="manage-tool-grid">
              {catalog.tools.map((tool) => (
                <div key={tool.name} className="manage-tool-option" data-tool-name={tool.name}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checkedNames.includes(tool.name)}
                      disabled={mode !== 'custom' || saving}
                      onChange={() => toggleTool(tool.name)}
                    />
                    <span className="manage-tool-name">{tool.name}</span>
                  </label>
                  <div className="manage-tool-meta">
                    <span className="mem-chip">{TOOL_KIND_LABELS[tool.kind] ?? tool.kind}</span>
                    {tool.mcp ? <span>外部工具 · {tool.mcp.serverName}</span> : null}
                  </div>
                  <p className="manage-tool-desc">{tool.description}</p>
                </div>
              ))}
            </div>
          </fieldset>

          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : '保存授权'}
            </button>
            {mode === 'custom' ? (
              <button
                type="button"
                className="btn btn--ghost btn--small"
                disabled={saving}
                onClick={() => void savePolicy('default')}
              >
                恢复默认策略
              </button>
            ) : null}
          </div>
        </form>
      )}
    </div>
  );
}
