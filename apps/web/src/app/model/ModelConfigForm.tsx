'use client';

import { useState } from 'react';

import type { ModelConfigView } from '@/lib/server-api';

const ERROR_TEXT: Record<string, string> = {
  VALIDATION_ERROR: '请检查填写内容：Base URL 须为 http(s) 地址且不含查询参数，API Key 与模型名不能为空',
  MODEL_NOT_CONFIGURED: '尚未保存模型配置，请先保存',
  MODEL_CONFIG_UNREADABLE: '模型配置无法解密，请重新填写 API Key 后保存',
  UNAUTHENTICATED: '登录已失效，请重新登录',
  FORBIDDEN_ORIGIN: '请求来源不被允许',
};

type Busy = 'save' | 'test' | 'delete' | null;

export function ModelConfigForm({ initialConfig }: { initialConfig: ModelConfigView | null }) {
  const [config, setConfig] = useState<ModelConfigView | null>(initialConfig);
  const [baseUrl, setBaseUrl] = useState(initialConfig?.baseUrl ?? '');
  const [model, setModel] = useState(initialConfig?.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy('save');
    setNotice(null);
    try {
      const payload: Record<string, string> = { baseUrl, model };
      if (apiKey.trim().length > 0) payload.apiKey = apiKey;
      const res = await fetch('/api/model-config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        window.location.assign('/login?redirect=%2Fmodel');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { code?: string; config?: ModelConfigView };
      if (!res.ok || !data.config) {
        setNotice({ kind: 'error', text: ERROR_TEXT[data.code ?? ''] ?? '保存失败，请稍后再试' });
        return;
      }
      setConfig(data.config);
      setBaseUrl(data.config.baseUrl);
      setModel(data.config.model);
      setApiKey('');
      setNotice({ kind: 'ok', text: '已保存模型配置（API Key 仅以掩码显示）' });
    } catch {
      setNotice({ kind: 'error', text: '网络错误，请稍后再试' });
    } finally {
      setBusy(null);
    }
  }

  async function handleTest() {
    if (busy) return;
    setBusy('test');
    setNotice(null);
    try {
      const res = await fetch('/api/model-config/test', { method: 'POST', credentials: 'same-origin' });
      if (res.status === 401) {
        window.location.assign('/login?redirect=%2Fmodel');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        ok?: boolean;
        latencyMs?: number;
        message?: string;
      };
      if (!res.ok) {
        setNotice({ kind: 'error', text: ERROR_TEXT[data.code ?? ''] ?? '测试连接失败，请稍后再试' });
        return;
      }
      if (data.ok) {
        setNotice({ kind: 'ok', text: `连接成功（${data.latencyMs ?? 0} ms）` });
      } else {
        setNotice({ kind: 'error', text: `连接失败：${data.message ?? '未知原因'}` });
      }
    } catch {
      setNotice({ kind: 'error', text: '网络错误，请稍后再试' });
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete() {
    if (busy) return;
    if (!window.confirm('确定删除模型配置？删除后需重新填写 API Key 才能发起对话。')) return;
    setBusy('delete');
    setNotice(null);
    try {
      const res = await fetch('/api/model-config', { method: 'DELETE', credentials: 'same-origin' });
      if (res.status === 401) {
        window.location.assign('/login?redirect=%2Fmodel');
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { code?: string };
        setNotice({ kind: 'error', text: ERROR_TEXT[data.code ?? ''] ?? '删除失败，请稍后再试' });
        return;
      }
      setConfig(null);
      setBaseUrl('');
      setModel('');
      setApiKey('');
      setNotice({ kind: 'info', text: '模型配置已删除；已有会话与消息不受影响' });
    } catch {
      setNotice({ kind: 'error', text: '网络错误，请稍后再试' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel" aria-label="模型配置">
      {config ? (
        <p className="panel-current">
          <span>已保存：{config.model}</span>
          <span>{config.baseUrl}</span>
          <span>API Key {config.apiKeyMasked}</span>
        </p>
      ) : (
        <p className="panel-current">
          <span>尚未配置模型服务</span>
        </p>
      )}

      <form className="form-stack" method="post" onSubmit={handleSave}>
        <div className="field">
          <label className="field-label" htmlFor="base-url">
            BASE URL
          </label>
          <input
            className="input"
            id="base-url"
            name="baseUrl"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.example.com/v1"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            required
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="api-key">
            API KEY
          </label>
          <div className="input-shell input-shell--password">
            <input
              className="input"
              id="api-key"
              name="apiKey"
              type={showKey ? 'text' : 'password'}
              autoComplete="new-password"
              spellCheck={false}
              placeholder={config ? `已保存（${config.apiKeyMasked}），留空保持不变` : '输入 API Key'}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <button
              type="button"
              className="input-affix"
              onClick={() => setShowKey((visible) => !visible)}
              aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
              aria-pressed={showKey}
            >
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="model-name">
            MODEL
          </label>
          <input
            className="input"
            id="model-name"
            name="model"
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="gpt-4o-mini"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            required
          />
        </div>

        {notice ? (
          <div
            className={`notice${notice.kind === 'error' ? ' notice--error' : notice.kind === 'ok' ? ' notice--ok' : ''}`}
            role={notice.kind === 'error' ? 'alert' : 'status'}
          >
            {notice.text}
          </div>
        ) : null}

        <div className="form-actions">
          <button type="submit" className="btn" disabled={busy !== null} aria-busy={busy === 'save'}>
            {busy === 'save' ? '保存中…' : '保存配置'}
          </button>
          <button type="button" className="btn btn--ghost" onClick={handleTest} disabled={busy !== null || !config}>
            {busy === 'test' ? '测试中…' : '测试连接'}
          </button>
          <button type="button" className="btn btn--danger" onClick={handleDelete} disabled={busy !== null || !config}>
            {busy === 'delete' ? '删除中…' : '删除配置'}
          </button>
        </div>
      </form>

      <p className="fine-print">
        API Key 使用服务端密钥加密后保存，接口与页面都不会回显明文；“测试连接”会使用已保存的配置向模型服务发送一条最小请求。
      </p>
    </section>
  );
}
