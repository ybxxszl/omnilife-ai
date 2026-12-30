'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import type { AgentSummary } from '@/lib/server-api';
import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime, previewText } from '@/lib/memory-format';
import { agentLabel, type DailyNoteItem } from '@/lib/memory-types';

interface DailyNotesPanelProps {
  agents: AgentSummary[];
}

function defaultAgentId(agents: AgentSummary[]): string {
  return (agents.find((agent) => agent.isDefault) ?? agents[0])?.id ?? '';
}

export function DailyNotesPanel({ agents }: DailyNotesPanelProps) {
  const [notes, setNotes] = useState<DailyNoteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [agentFilter, setAgentFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [filterError, setFilterError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [appendAgentId, setAppendAgentId] = useState(() => defaultAgentId(agents));
  const [appendDate, setAppendDate] = useState('');
  const [appendContent, setAppendContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (fromDate && toDate && fromDate > toDate) {
      setFilterError('开始日期不能晚于结束日期。');
      return;
    }
    setFilterError(null);
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (agentFilter) params.set('agentId', agentFilter);
    if (fromDate) params.set('from', fromDate);
    if (toDate) params.set('to', toDate);
    const query = params.toString();
    (async () => {
      try {
        const data = await memoryRequest<{ notes: DailyNoteItem[] }>(
          `/api/memory/daily-notes${query ? `?${query}` : ''}`,
        );
        if (cancelled) return;
        setNotes(data.notes);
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
  }, [agentFilter, fromDate, toDate, reloadKey]);

  async function appendNote(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const content = appendContent.trim();
    if (content.length < 1 || content.length > 2000) {
      setFormError('日记内容需要 1–2000 个字。');
      return;
    }
    if (!appendAgentId) {
      setFormError('先选一个助手。');
      return;
    }
    setSaving(true);
    setFormError(null);
    setSuccess(null);
    try {
      const body: Record<string, unknown> = { agentId: appendAgentId, content };
      if (appendDate) body.date = appendDate;
      const data = await memoryRequest<{ note: DailyNoteItem }>('/api/memory/daily-notes/append', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setAppendContent('');
      setSuccess(`已追加到 ${data.note.date} 的日记。`);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setFormError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="memory-panel">
      <div className="mem-filters">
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
        <label className="mem-field">
          <span>从</span>
          <input
            className="mem-input"
            type="date"
            value={fromDate}
            onChange={(event) => setFromDate(event.target.value)}
          />
        </label>
        <label className="mem-field">
          <span>到</span>
          <input
            className="mem-input"
            type="date"
            value={toDate}
            onChange={(event) => setToDate(event.target.value)}
          />
        </label>
      </div>
      {filterError ? (
        <div className="notice notice--error" role="alert">
          {filterError}
        </div>
      ) : null}

      <form className="mem-form" onSubmit={(event) => void appendNote(event)}>
        <div className="mem-form-head">
          <h3>追加日记</h3>
          <span className="mem-hint">日记只追加、不覆盖：同一天的新内容会接在后面。</span>
        </div>
        {formError ? (
          <div className="notice notice--error" role="alert">
            {formError}
          </div>
        ) : null}
        {success ? (
          <div className="notice notice--ok" role="status">
            {success}
          </div>
        ) : null}
        <div className="mem-form-row">
          <label className="mem-field">
            <span>助手</span>
            <select
              className="mem-select"
              value={appendAgentId}
              onChange={(event) => setAppendAgentId(event.target.value)}
            >
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.emoji} {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label className="mem-field">
            <span>日期（留空为今天）</span>
            <input
              className="mem-input"
              type="date"
              value={appendDate}
              onChange={(event) => setAppendDate(event.target.value)}
            />
          </label>
        </div>
        <label className="mem-field">
          <span>内容（1–2000 字）</span>
          <textarea
            className="mem-textarea"
            rows={4}
            maxLength={2000}
            value={appendContent}
            onChange={(event) => setAppendContent(event.target.value)}
          />
        </label>
        <div className="mem-form-actions">
          <button type="submit" className="btn btn--small" disabled={saving}>
            {saving ? '正在追加…' : '追加日记'}
          </button>
        </div>
      </form>

      {error ? (
        <div className="notice notice--error" role="alert">
          {error}{' '}
          <button type="button" className="icon-btn" onClick={() => setReloadKey((value) => value + 1)}>
            重试
          </button>
        </div>
      ) : null}

      {loading ? (
        <p className="mem-empty">正在加载每日日记…</p>
      ) : notes.length === 0 ? (
        <p className="mem-empty">还没有符合条件的日记。可以在上面追加一篇。</p>
      ) : (
        <ul className="mem-list">
          {notes.map((note) => {
            const isLong = note.content.length > 800;
            const isExpanded = Boolean(expanded[note.id]);
            return (
              <li key={note.id} className="mem-item">
                <div className="mem-item-head">
                  <div className="mem-meta">
                    <span className="mem-chip mem-chip--accent">{agentLabel(agents, note.agentId)}</span>
                    <span className="mem-chip">{note.date}</span>
                    <span>更新于 {formatDateTime(note.updatedAt)}</span>
                  </div>
                  {isLong ? (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setExpanded((prev) => ({ ...prev, [note.id]: !prev[note.id] }))}
                    >
                      {isExpanded ? '收起' : '展开全文'}
                    </button>
                  ) : null}
                </div>
                <p className="mem-content">
                  {isExpanded ? note.content : previewText(note.content, 800)}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
