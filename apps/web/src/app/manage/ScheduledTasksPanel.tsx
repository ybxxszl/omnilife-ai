'use client';

import { useEffect, useState } from 'react';
import { deleteScheduledTaskConfirm } from '@/lib/confirm-texts';
import { useConfirm } from '@/components/ConfirmDialog';
import type { FormEvent } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import type { AgentSummary } from '@/lib/server-api';
import {
  TASK_DELIVERY_LABELS,
  TASK_RETRY_OPTIONS,
  TASK_TIMEZONE_OPTIONS,
  TASK_TRIGGER_LABELS,
  describeTaskRetry,
  describeTaskRun,
  formatTaskTime,
  validateTaskForm,
  type ScheduledTaskSummary,
  type TaskDelivery,
  type TaskRunSummary,
} from '@/lib/task-types';

interface TaskFormState {
  name: string;
  prompt: string;
  schedule: string;
  timezone: string;
  delivery: TaskDelivery;
  agentId: string;
  enabled: boolean;
  model: string;
  maxRetries: number;
}

function emptyForm(agentId: string): TaskFormState {
  return {
    name: '',
    prompt: '',
    schedule: '0 8 * * *',
    timezone: 'Asia/Shanghai',
    delivery: 'inbox',
    agentId,
    enabled: true,
    model: '',
    maxRetries: 0,
  };
}

/** 平台管理「定时任务」标签页（D-063，REQ-20270101-scheduled-tasks）。 */
export function ScheduledTasksPanel() {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [tasks, setTasks] = useState<ScheduledTaskSummary[]>([]);
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<TaskFormState>(() => emptyForm(''));
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await memoryRequest<{ agents: AgentSummary[] }>('/api/agents');
        if (cancelled) return;
        setAgents(data.agents);
        setForm((prev) => {
          if (prev.agentId) return prev;
          const preferred = data.agents.find((agent) => agent.isDefault) ?? data.agents[0];
          return preferred ? { ...prev, agentId: preferred.id } : prev;
        });
      } catch {
        // 助手列表加载失败不影响任务列表；创建时会提示选择助手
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
    (async () => {
      try {
        const data = await memoryRequest<{ tasks: ScheduledTaskSummary[] }>('/api/scheduled-tasks');
        if (cancelled) return;
        setTasks(data.tasks);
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
    const preferred = agents.find((agent) => agent.isDefault) ?? agents[0];
    setEditingId(null);
    setForm(emptyForm(preferred?.id ?? ''));
    setFormError(null);
    setNotice(null);
    setFormMode('create');
  }

  function openEdit(task: ScheduledTaskSummary): void {
    setEditingId(task.id);
    setForm({
      name: task.name,
      prompt: task.prompt,
      schedule: task.schedule,
      timezone: task.timezone,
      delivery: task.delivery,
      agentId: task.agentId,
      enabled: task.enabled,
      model: task.model ?? '',
      maxRetries: task.maxRetries,
    });
    setFormError(null);
    setNotice(null);
    setFormMode('edit');
  }

  async function submitForm(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!formMode) return;
    const invalid = validateTaskForm(form);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    const payload = {
      name: form.name.trim(),
      prompt: form.prompt.trim(),
      schedule: form.schedule.trim().replace(/\s+/g, ' '),
      timezone: form.timezone,
      delivery: form.delivery,
      agentId: form.agentId,
      enabled: form.enabled,
      model: form.model.trim() || null,
      maxRetries: form.maxRetries,
    };
    setSaving(true);
    setFormError(null);
    try {
      if (formMode === 'create') {
        await memoryRequest('/api/scheduled-tasks', { method: 'POST', body: JSON.stringify(payload) });
        setNotice('定时任务已创建。');
      } else if (editingId) {
        await memoryRequest(`/api/scheduled-tasks/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice('定时任务已保存。');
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

  async function toggleEnabled(task: ScheduledTaskSummary): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      await memoryRequest(`/api/scheduled-tasks/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !task.enabled }),
      });
      setNotice(task.enabled ? `已停用「${task.name}」。` : `已启用「${task.name}」。`);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function runNow(task: ScheduledTaskSummary): Promise<void> {
    setError(null);
    setNotice(null);
    setRunning(task.id);
    try {
      const data = await memoryRequest<{ run: TaskRunSummary }>(
        `/api/scheduled-tasks/${encodeURIComponent(task.id)}/run`,
        { method: 'POST' },
      );
      const run = data.run;
      if (run.status === 'failed') {
        setNotice(`「${task.name}」运行失败：${run.error ?? '任务执行失败'}`);
      } else if (run.status === 'skipped') {
        setNotice(`「${task.name}」已跳过：${run.summary ?? '暂不可执行'}`);
      } else {
        setNotice(`已运行「${task.name}」：${run.summary ?? '已完成'}`);
      }
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRunning(null);
    }
  }

  async function deleteTask(task: ScheduledTaskSummary): Promise<void> {
    if (!(await confirm(deleteScheduledTaskConfirm(task.name)))) return;
    setError(null);
    setNotice(null);
    try {
      await memoryRequest(`/api/scheduled-tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
      if (editingId === task.id) {
        setFormMode(null);
        setEditingId(null);
      }
      setNotice(`已删除「${task.name}」。`);
      setReloadKey((value) => value + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <div className="memory-panel">
      <p className="mem-hint">
        定时任务会按 cron 时间在隔离会话里让指定助手执行一次，不会出现在你的会话列表里；选「投递到收件箱」时结果会放进收件箱。时间按北京时间展示。
      </p>

      <div className="mem-toolbar">
        <p className="mem-hint">
          执行时间按「分 时 日 月 周」5 段填写，例如 0 8 * * * 表示每天 8:00；也支持 *、*/n、a-b、a-b/n 与逗号列表。
        </p>
        <button type="button" className="btn btn--small" onClick={openCreate} disabled={saving}>
          新建任务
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
            <h3>{formMode === 'create' ? '新建定时任务' : `编辑定时任务：${form.name || '未命名'}`}</h3>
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
              <span>任务名称（1–50 字）</span>
              <input
                className="mem-input"
                value={form.name}
                maxLength={50}
                placeholder="每日简报"
                onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              />
            </label>
            <label className="mem-field">
              <span>执行助手</span>
              <select
                className="mem-select"
                value={form.agentId}
                onChange={(event) => setForm((prev) => ({ ...prev, agentId: event.target.value }))}
              >
                <option value="">选择助手</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.emoji} {agent.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="mem-form-row">
            <label className="mem-field">
              <span>执行时间（分 时 日 月 周）</span>
              <input
                className="mem-input"
                value={form.schedule}
                maxLength={120}
                placeholder="0 8 * * *"
                onChange={(event) => setForm((prev) => ({ ...prev, schedule: event.target.value }))}
              />
            </label>
            <label className="mem-field">
              <span>时区</span>
              <select
                className="mem-select"
                value={form.timezone}
                onChange={(event) => setForm((prev) => ({ ...prev, timezone: event.target.value }))}
              >
                {TASK_TIMEZONE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="mem-field">
              <span>投递方式</span>
              <select
                className="mem-select"
                value={form.delivery}
                onChange={(event) => setForm((prev) => ({ ...prev, delivery: event.target.value as TaskDelivery }))}
              >
                <option value="none">{TASK_DELIVERY_LABELS.none}</option>
                <option value="inbox">{TASK_DELIVERY_LABELS.inbox}</option>
              </select>
            </label>
          </div>
          <div className="mem-form-row">
            <label className="mem-field">
              <span>模型覆盖（可选，留空用默认模型，最多 128 字）</span>
              <input
                className="mem-input"
                value={form.model}
                maxLength={128}
                placeholder="留空使用默认模型"
                onChange={(event) => setForm((prev) => ({ ...prev, model: event.target.value }))}
              />
            </label>
            <label className="mem-field">
              <span>失败自动重试（定时触发失败后按 5/10/15 分钟重试）</span>
              <select
                className="mem-select"
                value={String(form.maxRetries)}
                onChange={(event) => setForm((prev) => ({ ...prev, maxRetries: Number(event.target.value) }))}
              >
                {TASK_RETRY_OPTIONS.map((option) => (
                  <option key={option.value} value={String(option.value)}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="mem-field">
            <span>任务指令（1–2000 字，每次执行都会发给助手）</span>
            <textarea
              className="mem-textarea"
              rows={3}
              maxLength={2000}
              placeholder="总结昨天的工作，并列出今天的三个重点。"
              value={form.prompt}
              onChange={(event) => setForm((prev) => ({ ...prev, prompt: event.target.value }))}
            />
          </label>
          <label className="mem-check">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(event) => setForm((prev) => ({ ...prev, enabled: event.target.checked }))}
            />
            <span>启用（到点自动执行）</span>
          </label>
          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : formMode === 'create' ? '创建任务' : '保存任务'}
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
        <p className="mem-empty">正在加载定时任务…</p>
      ) : tasks.length === 0 ? (
        <div className="mem-empty">
          <p>还没有定时任务。可以建一个每日简报，让助手每天按时交作业。</p>
          <button type="button" className="btn btn--ghost btn--small" onClick={openCreate}>
            新建任务
          </button>
        </div>
      ) : (
        <ul className="mem-list">
          {tasks.map((task) => (
            <li key={task.id} className="mem-item" data-task-name={task.name}>
              <div className="mem-item-head">
                <div>
                  <p className="mem-item-title">{task.name}</p>
                  <div className="mem-meta">
                    <span className="mem-chip mem-chip--accent">
                      {task.agent.emoji} {task.agent.name}
                    </span>
                    <span className="mem-chip">{task.enabled ? '启用' : '已停用'}</span>
                    <span className="mem-chip">{TASK_DELIVERY_LABELS[task.delivery]}</span>
                    {task.model ? <span className="mem-chip">模型：{task.model}</span> : null}
                    <span>下次执行 {task.enabled ? formatTaskTime(task.nextRunAt) : '—'}</span>
                    <span>最近执行 {formatTaskTime(task.lastRunAt)}</span>
                  </div>
                  <div className="mem-meta">
                    <span className={`task-run-status task-run-status--${task.lastRun?.status ?? 'none'}`}>
                      {describeTaskRun(task.lastRun)}
                    </span>
                    {task.lastRun ? (
                      <span>{TASK_TRIGGER_LABELS[task.lastRun.trigger] ?? task.lastRun.trigger}</span>
                    ) : null}
                    {describeTaskRetry(task) ? <span>{describeTaskRetry(task)}</span> : null}
                  </div>
                </div>
                <span className="mem-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => openEdit(task)}
                    disabled={saving || running !== null}
                    aria-label={`编辑任务：${task.name}`}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void toggleEnabled(task)}
                    disabled={saving || running !== null}
                    aria-label={`${task.enabled ? '停用' : '启用'}任务：${task.name}`}
                  >
                    {task.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void runNow(task)}
                    disabled={running !== null}
                    aria-label={`立即运行任务：${task.name}`}
                  >
                    {running === task.id ? '运行中…' : '立即运行'}
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    onClick={() => void deleteTask(task)}
                    disabled={saving || running !== null}
                    aria-label={`删除任务：${task.name}`}
                  >
                    删除
                  </button>
                </span>
              </div>
              <p className="mem-hint task-prompt-preview">{task.prompt}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
