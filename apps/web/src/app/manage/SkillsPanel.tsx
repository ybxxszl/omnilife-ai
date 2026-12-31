'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime } from '@/lib/memory-format';
import {
  SKILL_IMPORT_ACTION_LABELS,
  SKILL_IMPORT_REASON_LABELS,
  formatSkillAttachments,
  parseSkillAttachments,
  type ManagedAgent,
  type SkillDetail,
  type SkillImportReport,
  type SkillSummaryItem,
} from '@/lib/manage-types';

const REPORT_ITEMS_PREVIEW = 100;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

const IMPORT_TYPE_LABELS: Record<string, string> = {
  skill: '技能',
  ignored: '忽略',
  error: '失败',
};

interface SkillFormState {
  scope: 'global' | 'agent';
  agentId: string;
  slug: string;
  name: string;
  description: string;
  content: string;
  attachmentsText: string;
  enabled: boolean;
}

function validateSkillForm(form: SkillFormState, mode: 'create' | 'edit'): string | null {
  if (mode === 'create') {
    const slug = form.slug.trim();
    if (!slug) return '先给技能起一个 slug，例如 coffee-notes。';
    if (slug.length > 64 || !SLUG_PATTERN.test(slug)) {
      return 'slug 只能用小写字母、数字和连字符，1–64 位，且以字母或数字开头。';
    }
  }
  const name = form.name.trim();
  if (!name) return '技能名称不能为空，写 1–120 个字。';
  if (name.length > 120) return '技能名称最多 120 个字。';
  const description = form.description.trim();
  if (!description) return '技能描述不能为空，写 1–2000 个字。';
  if (description.length > 2000) return '技能描述最多 2000 个字。';
  const content = form.content.trim();
  if (!content) return '技能正文不能为空。';
  if (content.length > 200000) return '技能正文最多 200000 个字。';
  const attachments = parseSkillAttachments(form.attachmentsText);
  for (const item of attachments) {
    if (item.startsWith('/') || item.includes('\\') || item.split('/').some((segment) => segment === '..' || segment === '')) {
      return `附件路径要写相对路径，不能以 / 开头或包含 ..：${item}`;
    }
  }
  if (attachments.length > 200) return '附件最多 200 个。';
  if (form.scope === 'agent' && !form.agentId) return '助手级技能需要选一个助手。';
  return null;
}

export function SkillsPanel() {
  const [agents, setAgents] = useState<ManagedAgent[]>([]);
  const [skills, setSkills] = useState<SkillSummaryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [scope, setScope] = useState<'all' | 'global' | 'agent'>('all');
  const [agentId, setAgentId] = useState('');
  const [enabledFilter, setEnabledFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<SkillFormState>(() => emptyForm());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sourceDir, setSourceDir] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [report, setReport] = useState<SkillImportReport | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  function emptyForm(): SkillFormState {
    return {
      scope: 'global',
      agentId: '',
      slug: '',
      name: '',
      description: '',
      content: '',
      attachmentsText: '',
      enabled: true,
    };
  }

  function agentName(id: string | null): string {
    if (!id) return '全局';
    const agent = agents.find((item) => item.id === id);
    return agent ? `${agent.emoji} ${agent.name}` : '助手技能';
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await memoryRequest<{ agents: ManagedAgent[] }>('/api/agents/manage');
        if (cancelled) return;
        setAgents(data.agents);
        setForm((prev) => {
          if (prev.agentId) return prev;
          const preferred = data.agents.find((agent) => agent.isDefault) ?? data.agents[0];
          return preferred ? { ...prev, agentId: preferred.id } : prev;
        });
      } catch {
        // 助手列表加载失败不影响技能列表；助手选择器留空，创建助手级技能时会提示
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
    const params = new URLSearchParams();
    if (scope !== 'all') params.set('scope', scope);
    if (scope === 'agent' && agentId) params.set('agentId', agentId);
    if (enabledFilter) params.set('enabled', enabledFilter);
    if (appliedKeyword.trim()) params.set('q', appliedKeyword.trim());
    const query = params.toString();
    (async () => {
      try {
        const data = await memoryRequest<{ skills: SkillSummaryItem[] }>(`/api/skills${query ? `?${query}` : ''}`);
        if (cancelled) return;
        setSkills(data.skills);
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
  }, [scope, agentId, enabledFilter, appliedKeyword, reloadKey]);

  function applyFilters(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setAppliedKeyword(keyword);
  }

  function resetFilters(): void {
    setScope('all');
    setAgentId('');
    setEnabledFilter('');
    setKeyword('');
    setAppliedKeyword('');
  }

  function openCreate(): void {
    const preferred = agents.find((agent) => agent.isDefault) ?? agents[0];
    setEditingId(null);
    setForm({ ...emptyForm(), agentId: preferred?.id ?? '' });
    setFormError(null);
    setNotice(null);
    setFormMode('create');
  }

  async function openEdit(skill: SkillSummaryItem): Promise<void> {
    setNotice(null);
    setFormError(null);
    try {
      const data = await memoryRequest<{ skill: SkillDetail }>(`/api/skills/${encodeURIComponent(skill.id)}`);
      const detail = data.skill;
      setEditingId(detail.id);
      setForm({
        scope: detail.agentId ? 'agent' : 'global',
        agentId: detail.agentId ?? (agents.find((agent) => agent.isDefault)?.id ?? ''),
        slug: detail.slug,
        name: detail.name,
        description: detail.description,
        content: detail.content,
        attachmentsText: formatSkillAttachments(detail.attachments),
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
    const invalid = validateSkillForm(form, formMode);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    const payload = {
      name: form.name.trim(),
      description: form.description.trim(),
      content: form.content.trim(),
      attachments: parseSkillAttachments(form.attachmentsText),
      enabled: form.enabled,
    };
    setSaving(true);
    setFormError(null);
    try {
      if (formMode === 'create') {
        const body: Record<string, unknown> = { slug: form.slug.trim(), ...payload };
        if (form.scope === 'agent') body.agentId = form.agentId;
        await memoryRequest('/api/skills', { method: 'POST', body: JSON.stringify(body) });
        setNotice('技能已创建。');
      } else if (editingId) {
        await memoryRequest(`/api/skills/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice('技能已保存。');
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

  async function toggleEnabled(skill: SkillSummaryItem): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      await memoryRequest(`/api/skills/${encodeURIComponent(skill.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !skill.enabled }),
      });
      setNotice(skill.enabled ? `已停用「${skill.name}」。` : `已启用「${skill.name}」。`);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function deleteSkill(skill: SkillSummaryItem): Promise<void> {
    if (!window.confirm(`删除技能「${skill.name}」吗？删了就找不回来了。`)) return;
    setError(null);
    setNotice(null);
    try {
      await memoryRequest(`/api/skills/${encodeURIComponent(skill.id)}`, { method: 'DELETE' });
      if (editingId === skill.id) {
        setFormMode(null);
        setEditingId(null);
      }
      setNotice(`已删除「${skill.name}」。`);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function runImport(dryRun: boolean): Promise<void> {
    const dir = sourceDir.trim();
    if (!dir) {
      setImportError('先填服务器上 openclaw-workspace 的绝对路径。');
      return;
    }
    if (!dir.startsWith('/') || dir.length > 1024) {
      setImportError('源目录要填服务器上的绝对路径，例如 /Users/you/openclaw-workspace。');
      return;
    }
    if (!dryRun) {
      const confirmed = window.confirm(
        overwrite
          ? `确定从 ${dir} 导入技能并覆盖更新吗？\n已导入过的技能会按源文件覆盖名称、描述、正文与附件清单（保留原 slug 与启用状态）；同范围重名的其他技能仍会跳过。`
          : `确定从 ${dir} 导入技能吗？\n已存在或同范围重名的技能会跳过，不会覆盖你手动改过的内容。`,
      );
      if (!confirmed) return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const data = await memoryRequest<SkillImportReport>(dryRun ? '/api/skills/import/dry-run' : '/api/skills/import', {
        method: 'POST',
        body: JSON.stringify({ sourceDir: dir, overwrite }),
      });
      setReport(data);
      if (!dryRun) setReloadKey((value) => value + 1);
    } catch (caught) {
      setImportError(errorMessage(caught));
    } finally {
      setImporting(false);
    }
  }

  const summary = report?.summary;
  const previewItems = report ? report.items.slice(0, REPORT_ITEMS_PREVIEW) : [];

  return (
    <div className="memory-panel">
      <p className="mem-hint">
        技能是按需加载的工作流说明：全局技能对所有助手可用，助手级技能只属于对应助手；停用的技能不会进入对话上下文。
      </p>

      <div className="mem-toolbar">
        <form className="mem-filters" onSubmit={applyFilters}>
          <label className="mem-field">
            <span>范围</span>
            <select
              className="mem-select"
              value={scope}
              onChange={(event) => setScope(event.target.value as 'all' | 'global' | 'agent')}
            >
              <option value="all">全部</option>
              <option value="global">全局</option>
              <option value="agent">助手级</option>
            </select>
          </label>
          {scope === 'agent' ? (
            <label className="mem-field">
              <span>助手</span>
              <select className="mem-select" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
                <option value="">全部助手</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.emoji} {agent.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="mem-field">
            <span>状态</span>
            <select className="mem-select" value={enabledFilter} onChange={(event) => setEnabledFilter(event.target.value)}>
              <option value="">全部</option>
              <option value="true">启用</option>
              <option value="false">已停用</option>
            </select>
          </label>
          <label className="mem-field mem-field--grow">
            <span>关键词</span>
            <input
              className="mem-input"
              value={keyword}
              maxLength={100}
              placeholder="搜名称、slug 或描述"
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
          新建技能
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
            <h3>{formMode === 'create' ? '新建技能' : `编辑技能：${form.name || form.slug}`}</h3>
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
            {formMode === 'create' ? (
              <>
                <label className="mem-field">
                  <span>范围</span>
                  <select
                    className="mem-select"
                    value={form.scope}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, scope: event.target.value as 'global' | 'agent' }))
                    }
                  >
                    <option value="global">全局（所有助手可见）</option>
                    <option value="agent">助手级</option>
                  </select>
                </label>
                {form.scope === 'agent' ? (
                  <label className="mem-field">
                    <span>所属助手</span>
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
                  <span>slug（1–64，小写字母/数字/连字符）</span>
                  <input
                    className="mem-input"
                    value={form.slug}
                    maxLength={64}
                    placeholder="coffee-notes"
                    onChange={(event) => setForm((prev) => ({ ...prev, slug: event.target.value }))}
                  />
                </label>
              </>
            ) : (
              <label className="mem-field">
                <span>slug（创建后不可改）</span>
                <input className="mem-input" value={form.slug} readOnly aria-readonly="true" />
              </label>
            )}
            <label className="mem-field">
              <span>名称（1–120 字）</span>
              <input
                className="mem-input"
                value={form.name}
                maxLength={120}
                placeholder="咖啡笔记整理"
                onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              />
            </label>
          </div>
          <label className="mem-field">
            <span>描述（1–2000 字，会出现在技能目录里）</span>
            <textarea
              className="mem-textarea"
              rows={2}
              maxLength={2000}
              placeholder="整理咖啡相关的笔记与冲煮记录"
              value={form.description}
              onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
            />
          </label>
          <label className="mem-field">
            <span>正文（必填，≤ 200000 字）</span>
            <textarea
              className="mem-textarea mem-textarea--tall"
              rows={8}
              maxLength={200000}
              placeholder="写下技能的工作流步骤…"
              value={form.content}
              onChange={(event) => setForm((prev) => ({ ...prev, content: event.target.value }))}
            />
          </label>
          <label className="mem-field">
            <span>附件清单（可选，每行一个相对路径，只记录不读取）</span>
            <textarea
              className="mem-textarea"
              rows={2}
              value={form.attachmentsText}
              placeholder="scripts/helper.js"
              onChange={(event) => setForm((prev) => ({ ...prev, attachmentsText: event.target.value }))}
            />
          </label>
          <label className="mem-check">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(event) => setForm((prev) => ({ ...prev, enabled: event.target.checked }))}
            />
            <span>启用（进入对话技能目录）</span>
          </label>
          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : formMode === 'create' ? '创建技能' : '保存技能'}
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
        <p className="mem-empty">正在加载技能列表…</p>
      ) : skills.length === 0 ? (
        <div className="mem-empty">
          <p>还没有符合条件的技能。</p>
          <button type="button" className="btn btn--ghost btn--small" onClick={openCreate}>
            新建技能
          </button>
        </div>
      ) : (
        <ul className="mem-list">
          {skills.map((skill) => (
            <li key={skill.id} className="mem-item" data-skill-slug={skill.slug}>
              <div className="mem-item-head">
                <div>
                  <p className="mem-item-title">{skill.name}</p>
                  <div className="mem-meta">
                    <span className="mem-chip mem-chip--accent">{agentName(skill.agentId)}</span>
                    <span className="mem-chip">{skill.enabled ? '启用' : '已停用'}</span>
                    <span>slug · {skill.slug}</span>
                    <span>{skill.contentLength} 字</span>
                    <span>{skill.attachmentCount} 个附件</span>
                    {skill.sourceKey ? <span>导入</span> : null}
                    <span>更新于 {formatDateTime(skill.updatedAt)}</span>
                  </div>
                </div>
                <span className="mem-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void openEdit(skill)}
                    disabled={saving}
                    aria-label={`编辑技能：${skill.name}`}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void toggleEnabled(skill)}
                    disabled={saving}
                    aria-label={`${skill.enabled ? '停用' : '启用'}技能：${skill.name}`}
                  >
                    {skill.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    onClick={() => void deleteSkill(skill)}
                    disabled={saving}
                    aria-label={`删除技能：${skill.name}`}
                  >
                    删除
                  </button>
                </span>
              </div>
              <p className="mem-content">{skill.description}</p>
            </li>
          ))}
        </ul>
      )}

      <section className="mem-section" aria-labelledby="skill-import-title">
        <div className="mem-section-head">
          <div>
            <h3 id="skill-import-title">从 openclaw-workspace 导入技能</h3>
            <p className="mem-hint">
              填服务器上的绝对路径。先预览只会读文件、出报告，不会写数据库；默认已存在或同范围重名的技能会跳过，勾选覆盖更新则按源文件覆盖已导入技能的内容（保留 slug 与启用状态）。
            </p>
          </div>
        </div>
        <form
          className="mem-filters"
          onSubmit={(event) => {
            event.preventDefault();
            void runImport(true);
          }}
        >
          <label className="mem-field mem-field--grow">
            <span>源目录（服务器绝对路径）</span>
            <input
              className="mem-input"
              value={sourceDir}
              maxLength={1024}
              placeholder="/Users/you/openclaw-workspace"
              onChange={(event) => setSourceDir(event.target.value)}
            />
          </label>
          <button type="submit" className="btn btn--small" disabled={importing || !sourceDir.trim()}>
            {importing ? '正在处理…' : '预览导入'}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            disabled={importing || !sourceDir.trim()}
            onClick={() => void runImport(false)}
          >
            开始导入
          </button>
        </form>
        <div className="mem-import-options">
          <label className="mem-check">
            <input
              type="checkbox"
              data-import-overwrite="skills"
              checked={overwrite}
              onChange={(event) => setOverwrite(event.target.checked)}
            />
            <span>覆盖更新已导入过的技能（保留 slug 与启用状态）</span>
          </label>
        </div>
        {importError ? (
          <div className="notice notice--error" role="alert">
            {importError}
          </div>
        ) : null}
        {report && summary ? (
          <div className="mem-report">
            <div className="mem-report-head">
              <h4>{report.dryRun ? '预览结果（未写入数据库）' : '导入结果（已写入）'}</h4>
              <span className="mem-hint">源目录：{report.sourceDir}</span>
            </div>
            <dl className="mem-stats">
              <div className="mem-stat">
                <dt>读取文件</dt>
                <dd>{summary.sourceFiles}</dd>
              </div>
              <div className="mem-stat">
                <dt>技能</dt>
                <dd>
                  创建 {summary.skillsCreated} · 更新 {summary.skillsUpdated} · 跳过 {summary.skillsSkipped}
                </dd>
              </div>
              <div className="mem-stat">
                <dt>忽略 / 失败</dt>
                <dd>
                  {summary.ignored} / {summary.errors}
                </dd>
              </div>
            </dl>
            {report.warnings.length > 0 ? (
              <div className="notice" role="status">
                <strong>有 {report.warnings.length} 条提醒：</strong>
                <ul className="mem-warning-list">
                  {report.warnings.map((warning, index) => (
                    <li key={`${warning.source}-${index}`}>
                      {warning.source}：{warning.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {report.items.length > 0 ? (
              <div className="mem-table-wrap">
                <table className="mem-table">
                  <caption className="mem-hint">
                    逐项明细（共 {report.items.length} 项
                    {report.itemsTruncated ? '，报告已截断' : ''}
                    {report.items.length > REPORT_ITEMS_PREVIEW ? `，这里只显示前 ${REPORT_ITEMS_PREVIEW} 项` : ''}）
                  </caption>
                  <thead>
                    <tr>
                      <th>类型</th>
                      <th>动作</th>
                      <th>来源 / 目标</th>
                      <th>说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewItems.map((item, index) => (
                      <tr key={`${item.source}-${item.action}-${index}`}>
                        <td>{IMPORT_TYPE_LABELS[item.type] ?? item.type}</td>
                        <td>{SKILL_IMPORT_ACTION_LABELS[item.action] ?? item.action}</td>
                        <td className="mem-table-path">
                          {item.source}
                          {item.target ? ` → ${item.target}` : ''}
                        </td>
                        <td>
                          {item.reason
                            ? SKILL_IMPORT_REASON_LABELS[item.reason] ?? item.reason
                            : item.detail ?? ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
