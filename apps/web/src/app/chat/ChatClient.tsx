'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ChatMessage, ConversationSummary } from '@/lib/server-api';
import { SseParser } from '@/lib/sse';

const ERROR_TEXT: Record<string, string> = {
  VALIDATION_ERROR: '消息需为 1–8000 个字符且不含非法控制字符',
  MODEL_NOT_CONFIGURED: '尚未配置模型服务，请先前往模型配置',
  MODEL_CONFIG_UNREADABLE: '模型配置无法解密，请重新填写 API Key',
  GENERATION_IN_PROGRESS: '该会话正在生成回复，请稍候',
  NOT_FOUND: '会话不存在或已被删除',
  UNAUTHENTICATED: '登录已失效，请重新登录',
  FORBIDDEN_ORIGIN: '请求来源不被允许',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sortConversations(list: ConversationSummary[]): ConversationSummary[] {
  return [...list].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

function redirectToLogin(target: string): void {
  window.location.assign(`/login?redirect=${encodeURIComponent(target)}`);
}

async function consumeStream(
  res: Response,
  onEvent: (event: string, data: Record<string, unknown>) => void,
): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const dispatch = (events: { event: string; data: string }[]): void => {
    for (const item of events) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(item.data) as Record<string, unknown>;
      } catch {
        continue;
      }
      onEvent(item.event, parsed);
    }
  };
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    dispatch(parser.push(decoder.decode(chunk.value, { stream: true })));
  }
  dispatch([...parser.push(decoder.decode()), ...parser.end()]);
}

export interface ChatClientProps {
  initialConversations: ConversationSummary[];
  initialActiveId: string | null;
  initialMessages: ChatMessage[];
  modelConfigured: boolean;
}

export function ChatClient({
  initialConversations,
  initialActiveId,
  initialMessages,
  modelConfigured,
}: ChatClientProps) {
  const [conversations, setConversations] = useState<ConversationSummary[]>(initialConversations);
  const [activeId, setActiveId] = useState<string | null>(initialActiveId);
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [hasModelConfig, setHasModelConfig] = useState(modelConfigured);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages, streaming]);

  // 组件卸载（如客户端导航离开 /chat）时中止在途生成，避免服务端继续生成后回调已卸载组件
  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const loadDetail = useCallback(async (id: string): Promise<void> => {
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      if (!res.ok) {
        setMessages([]);
        return;
      }
      const data = (await res.json()) as { conversation: ConversationSummary; messages: ChatMessage[] };
      setMessages(data.messages);
      setConversations((prev) => {
        const exists = prev.some((item) => item.id === data.conversation.id);
        const next = exists
          ? prev.map((item) => (item.id === data.conversation.id ? data.conversation : item))
          : [data.conversation, ...prev];
        return sortConversations(next);
      });
    } catch {
      // 网络失败保留当前界面状态
    }
  }, []);

  async function selectConversation(id: string): Promise<void> {
    if (streaming || id === activeId) return;
    setActiveId(id);
    setError(null);
    setRenamingId(null);
    window.history.replaceState(null, '', `/chat?c=${encodeURIComponent(id)}`);
    await loadDetail(id);
  }

  async function createConversation(): Promise<void> {
    if (streaming) return;
    setError(null);
    try {
      const res = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({}),
      });
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { code?: string; conversation?: ConversationSummary };
      if (!res.ok || !data.conversation) {
        setError(ERROR_TEXT[data.code ?? ''] ?? '创建会话失败，请稍后再试');
        return;
      }
      const created = data.conversation;
      setConversations((prev) => [created, ...prev]);
      setActiveId(created.id);
      setMessages([]);
      setRenamingId(null);
      window.history.replaceState(null, '', `/chat?c=${encodeURIComponent(created.id)}`);
      inputRef.current?.focus();
    } catch {
      setError('网络错误，请稍后再试');
    }
  }

  function startRename(conversation: ConversationSummary): void {
    setRenamingId(conversation.id);
    setRenameValue(conversation.title);
  }

  async function submitRename(id: string): Promise<void> {
    const title = renameValue.trim();
    if (title.length < 1 || title.length > 100) {
      setError('会话标题需为 1–100 个字符');
      return;
    }
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ title }),
      });
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { code?: string; conversation?: ConversationSummary };
      if (!res.ok || !data.conversation) {
        setError(ERROR_TEXT[data.code ?? ''] ?? '重命名失败，请稍后再试');
        return;
      }
      const updated = data.conversation;
      setConversations((prev) => prev.map((item) => (item.id === id ? updated : item)));
      setRenamingId(null);
      setError(null);
    } catch {
      setError('网络错误，请稍后再试');
    }
  }

  async function deleteConversation(id: string): Promise<void> {
    if (streaming) return;
    if (!window.confirm('确定删除该会话及其全部消息？删除后不可恢复。')) return;
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      if (!res.ok && res.status !== 404) {
        setError('删除会话失败，请稍后再试');
        return;
      }
      const remaining = conversations.filter((item) => item.id !== id);
      setConversations(remaining);
      if (activeId === id) {
        const next = remaining[0] ?? null;
        setActiveId(next?.id ?? null);
        setMessages([]);
        window.history.replaceState(null, '', next ? `/chat?c=${encodeURIComponent(next.id)}` : '/chat');
        if (next) await loadDetail(next.id);
      }
    } catch {
      setError('网络错误，请稍后再试');
    }
  }

  async function syncAfterAbort(id: string, expectedText: string): Promise<void> {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await sleep(120);
      try {
        const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (!res.ok) continue;
        const data = (await res.json()) as { conversation: ConversationSummary; messages: ChatMessage[] };
        const last = data.messages[data.messages.length - 1];
        const synced = expectedText.length === 0 || last?.role === 'assistant';
        if (synced) {
          setMessages(data.messages);
          setConversations((prev) =>
            sortConversations(prev.map((item) => (item.id === data.conversation.id ? data.conversation : item))),
          );
          return;
        }
      } catch {
        // 重试直到超时
      }
    }
    await loadDetail(id);
  }

  async function sendMessage(): Promise<void> {
    const content = input.trim();
    // sendingRef 同步加锁：避免 streaming 状态尚未渲染时极快双击发出两次请求
    if (sendingRef.current || streaming || !activeId || content.length === 0) return;
    if (content.length > 8000) {
      setError(ERROR_TEXT.VALIDATION_ERROR);
      return;
    }
    sendingRef.current = true;

    setError(null);
    setInput('');
    const localUserId = `local-user-${Date.now()}`;
    const localAssistantId = `local-assistant-${Date.now()}`;
    const now = new Date().toISOString();
    setMessages((prev) => [
      ...prev,
      { id: localUserId, role: 'user', content, createdAt: now },
      { id: localAssistantId, role: 'assistant', content: '', createdAt: now },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    const conversationId = activeId;
    let accumulated = '';
    let gotDone = false;

    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ content }),
        signal: controller.signal,
      });
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { code?: string };
        setError(ERROR_TEXT[data.code ?? ''] ?? '发送失败，请稍后再试');
        if (data.code === 'MODEL_NOT_CONFIGURED' || data.code === 'MODEL_CONFIG_UNREADABLE') {
          setHasModelConfig(false);
        }
        // 消息未被接受：恢复输入内容，避免用户重打
        setInput(content);
        await loadDetail(conversationId);
        return;
      }

      let gotError = false;
      await consumeStream(res, (event, data) => {
        if (event === 'delta' && typeof data.text === 'string' && data.text.length > 0) {
          const text = data.text;
          accumulated += text;
          setMessages((prev) =>
            prev.map((message) =>
              message.id === localAssistantId ? { ...message, content: message.content + text } : message,
            ),
          );
        } else if (event === 'done') {
          gotDone = true;
          const message = data.message as ChatMessage | undefined;
          const conversation = data.conversation as ConversationSummary | undefined;
          if (message) {
            setMessages((prev) => prev.map((item) => (item.id === localAssistantId ? message : item)));
          }
          if (conversation) {
            setConversations((prev) =>
              sortConversations(prev.map((item) => (item.id === conversation.id ? conversation : item))),
            );
          }
        } else if (event === 'error') {
          gotError = true;
          const code = typeof data.code === 'string' ? data.code : '';
          setError(ERROR_TEXT[code] ?? (typeof data.message === 'string' ? data.message : '生成失败，请稍后再试'));
        }
      });

      if (gotError) {
        // 服务端已保存已生成部分：拉取详情同步真实消息（空占位被移除）
        await loadDetail(conversationId);
      } else if (!gotDone) {
        // 流在未收到 done/error 的情况下结束（代理或网络截断）：以服务端实际落库为准
        setError('连接中断，已同步当前回复');
        await syncAfterAbort(conversationId, accumulated);
      }
    } catch (caught) {
      const name = (caught as { name?: string } | null)?.name;
      if (name === 'AbortError') {
        await syncAfterAbort(conversationId, accumulated);
      } else {
        setError('网络错误，请稍后再试');
        await sleep(150);
        await loadDetail(conversationId);
      }
    } finally {
      sendingRef.current = false;
      setStreaming(false);
      abortRef.current = null;
      if (gotDone) inputRef.current?.focus();
    }
  }

  function stopGeneration(): void {
    abortRef.current?.abort();
  }

  const activeConversation = conversations.find((item) => item.id === activeId) ?? null;

  return (
    <div className="chat-shell">
      <aside className="chat-side" aria-label="会话列表">
        <div className="chat-side-head">
          <span className="chat-side-title">CONVERSATIONS</span>
          <button type="button" className="btn btn--small" onClick={() => void createConversation()} disabled={streaming}>
            新建会话
          </button>
        </div>
        {conversations.length === 0 ? (
          <p className="chat-side-empty">还没有会话。</p>
        ) : (
          <ul className="conv-list">
            {conversations.map((conversation) => (
              <li
                key={conversation.id}
                className={`conv-item${conversation.id === activeId ? ' is-active' : ''}`}
              >
                {renamingId === conversation.id ? (
                  <form
                    className="conv-rename"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitRename(conversation.id);
                    }}
                  >
                    <input
                      aria-label="会话标题"
                      value={renameValue}
                      maxLength={100}
                      autoFocus
                      onChange={(event) => setRenameValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setRenamingId(null);
                      }}
                    />
                    <button type="submit" className="icon-btn" aria-label="保存标题">
                      保存
                    </button>
                    <button type="button" className="icon-btn" onClick={() => setRenamingId(null)}>
                      取消
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      className="conv-select"
                      onClick={() => void selectConversation(conversation.id)}
                      title={conversation.title}
                      disabled={streaming}
                    >
                      {conversation.title}
                    </button>
                    <span className="conv-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => startRename(conversation)}
                        disabled={streaming}
                        aria-label={`重命名会话：${conversation.title}`}
                      >
                        重命名
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--danger"
                        onClick={() => void deleteConversation(conversation.id)}
                        disabled={streaming}
                        aria-label={`删除会话：${conversation.title}`}
                      >
                        删除
                      </button>
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section className="chat-main" aria-label="对话">
        {!hasModelConfig ? (
          <div className="notice chat-notice" role="status">
            尚未配置模型服务，请先
            <Link href="/model">前往模型配置</Link>。
          </div>
        ) : null}
        {error ? (
          <div className="notice notice--error chat-notice" role="alert">
            {error}
          </div>
        ) : null}

        {activeId ? (
          <>
            <header className="chat-head">
              <h1>{activeConversation?.title ?? '会话'}</h1>
              <span className="chat-meta">OPENAI-COMPATIBLE · STREAM</span>
            </header>

            <div className="chat-messages" aria-live="polite">
              {messages.length === 0 && !streaming ? (
                <p className="chat-empty">发送第一条消息，开始对话。</p>
              ) : null}
              {messages.map((message, index) => {
                const isStreamingTail =
                  streaming && message.role === 'assistant' && index === messages.length - 1;
                return (
                  <article key={message.id} className={`msg msg--${message.role}`}>
                    <span className="msg-role">{message.role === 'user' ? '你' : 'AI'}</span>
                    <p className={`msg-body${isStreamingTail ? ' msg-cursor' : ''}`}>{message.content}</p>
                  </article>
                );
              })}
              <div ref={endRef} />
            </div>

            <div className="chat-composer">
              <textarea
                ref={inputRef}
                className="chat-input"
                aria-label="消息内容"
                placeholder={hasModelConfig ? '输入消息，Enter 发送，Shift+Enter 换行' : '请先配置模型服务'}
                value={input}
                maxLength={8000}
                rows={2}
                disabled={!hasModelConfig || streaming}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void sendMessage();
                  }
                }}
              />
              <div className="chat-composer-row">
                <span className="chat-hint">{input.trim().length}/8000</span>
                {streaming ? (
                  <button type="button" className="btn btn--ghost" onClick={stopGeneration}>
                    停止生成
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void sendMessage()}
                    disabled={!hasModelConfig || input.trim().length === 0}
                  >
                    发送
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="chat-empty">
            <div>
              <p>还没有打开的会话。</p>
              <button type="button" className="btn" onClick={() => void createConversation()} disabled={streaming}>
                新建会话
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
