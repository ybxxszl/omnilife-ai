'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { formatDateTime } from '@/lib/memory-format';
import type { UserProfileResponse } from '@/lib/memory-types';

const PROFILE_MAX = 20000;

/** 用户画像编辑（REQ-20261231-gap-fill，D-062）：读取 /api/memory/profile，保存 PUT 覆盖或清空。 */
export function ProfilePanel() {
  const [content, setContent] = useState('');
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        const data = await memoryRequest<UserProfileResponse>('/api/memory/profile');
        if (cancelled) return;
        setContent(data.profile.content);
        setUpdatedAt(data.profile.updatedAt);
        setLoading(false);
      } catch (caught) {
        if (cancelled) return;
        setLoadError(errorMessage(caught));
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  async function saveProfile(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setNotice(null);
    setSaveError(null);
    if (content.length > PROFILE_MAX) {
      setSaveError(`用户画像最多 ${PROFILE_MAX} 个字，现在有 ${content.length} 个字。`);
      return;
    }
    setSaving(true);
    try {
      const data = await memoryRequest<UserProfileResponse>('/api/memory/profile', {
        method: 'PUT',
        body: JSON.stringify({ content }),
      });
      setContent(data.profile.content);
      setUpdatedAt(data.profile.updatedAt);
      setNotice('用户画像已保存，下次对话就会用上。');
    } catch (caught) {
      setSaveError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="memory-panel">
        <p className="mem-empty">正在加载用户画像…</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="memory-panel">
        <div className="notice notice--error" role="alert">
          {loadError}{' '}
          <button type="button" className="icon-btn" onClick={() => setReloadKey((value) => value + 1)}>
            重试
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="memory-panel">
      <section className="mem-section" aria-labelledby="memory-profile-title">
        <div className="mem-section-head">
          <div>
            <h3 id="memory-profile-title">用户画像</h3>
            <p className="mem-hint">
              关于你的长期信息（称呼、习惯、偏好等），所有助手都会读到；留空保存就是清空画像。也可以从
              openclaw-workspace 的 USER.md 导入。
            </p>
          </div>
        </div>
        <form className="mem-form" onSubmit={(event) => void saveProfile(event)}>
          <label className="mem-field">
            <span>画像内容（≤ {PROFILE_MAX} 字）</span>
            <textarea
              className="mem-textarea mem-textarea--tall"
              rows={12}
              maxLength={PROFILE_MAX}
              placeholder="比如：叫我阿言，习惯晚上工作，咖啡只喝手冲…"
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setNotice(null);
              }}
            />
          </label>
          {saveError ? (
            <div className="notice notice--error" role="alert">
              {saveError}
            </div>
          ) : null}
          {notice ? (
            <div className="notice notice--ok" role="status">
              {notice}
            </div>
          ) : null}
          <div className="mem-form-actions">
            <button type="submit" className="btn btn--small" disabled={saving}>
              {saving ? '正在保存…' : '保存用户画像'}
            </button>
            <span className="mem-hint">
              {content.length} / {PROFILE_MAX} 字
              {updatedAt ? ` · 上次保存于 ${formatDateTime(updatedAt)}` : ' · 还没有保存过'}
            </span>
          </div>
        </form>
      </section>
    </div>
  );
}
