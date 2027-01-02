'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  describeContextNotice,
  parseContextNotice,
  type ContextNotice,
} from '@/lib/chat-context';
import { ERROR_TEXT, MODEL_UNCONFIGURED_HINT, NETWORK_ERROR_TEXT, errorText } from '@/lib/messages';
import type { AgentSummary, ChatMessage, ConversationSummary, HistoryToolCall } from '@/lib/server-api';
import { SseParser } from '@omnilife/shared';

const TOOL_LABELS: Record<string, string> = {
  read_skill: '读取技能',
  search_memory: '检索记忆',
  get_current_time: '获取当前时间',
  save_memory: '保存记忆',
  append_daily_note: '追加今日日记',
  save_shared_memory: '保存共享记忆',
  save_knowledge_page: '保存知识页',
};

type ToolStatus = 'confirming' | 'running' | 'done' | 'failed' | 'denied' | 'expired';

interface ToolCallStatus {
  id: string;
  name: string;
  status: ToolStatus;
  /** 写入工具确认（D-059）：等待确认时的确认记录 id 与提交中标记。 */
  confirmationId?: string;
  arguments?: string;
  submitting?: boolean;
}

function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

function toolStatusText(status: ToolStatus): string {
  if (status === 'confirming') return '等待确认';
  if (status === 'running') return '正在调用工具';
  if (status === 'done') return '已完成';
  if (status === 'denied') return '已拒绝';
  if (status === 'expired') return '确认超时';
  return '失败';
}

/** 历史工具调用状态（D-062）映射到展示状态：timeout 复用「确认超时」样式。 */
function historyToolStatus(status: HistoryToolCall['status']): ToolStatus {
  if (status === 'denied') return 'denied';
  if (status === 'timeout') return 'expired';
  if (status === 'failed') return 'failed';
  return 'done';
}

/** 本地 Blob 下载（D-062）：导出内容只保存在当前设备。 */
function downloadBlob(filename: string, content: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const TOOL_PREVIEW_MAX = 200;

/**
 * 确认内容预览（D-059 / D-060）：优先取参数 JSON 的 content 字段；
 * 无 content 字段（如外部 MCP 工具）时展示参数 JSON 摘要；解析失败则原样截断展示。
 */
function toolPreview(argumentsText?: string): string {
  const raw = (argumentsText ?? '').trim();
  let text = raw;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (typeof record.content === 'string') {
        text = record.content.trim();
      } else if (typeof record.body === 'string') {
        const title = typeof record.title === 'string' ? record.title.trim() : '';
        text = title ? `${title}\n${record.body.trim()}` : record.body.trim();
      } else if (Object.keys(record).length > 0) {
        text = JSON.stringify(record);
      } else {
        text = '';
      }
    }
  } catch {
    // 非法 JSON 按原文展示
  }
  if (text.length === 0) return '（无内容预览）';
  return text.length > TOOL_PREVIEW_MAX ? `${text.slice(0, TOOL_PREVIEW_MAX)}…` : text;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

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

export interface ChatDrawerProps {
  /** true：会话列表与首条会话详情已由服务端预取（/chat 直达）；false：打开后客户端拉取。 */
  initialLoaded: boolean;
  initialConversations: ConversationSummary[];
  initialActiveId: string | null;
  initialMessages: ChatMessage[];
  /** 首条会话详情的上下文提示（D-064）；无裁剪时为 null。 */
  initialContext?: ContextNotice | null;
  /** 模型服务是否已配置：null 表示未知，按已配置渲染（发送时由后端报 MODEL_NOT_CONFIGURED）。 */
  modelConfigured: boolean | null;
  /** 当前空间的启用助手；空列表时隐藏助手选择器（仍可创建默认助手会话）。 */
  agents: AgentSummary[];
  onClose(): void;
}

export function ChatDrawer({
  initialLoaded,
  initialConversations,
  initialActiveId,
  initialMessages,
  initialContext = null,
  modelConfigured,
  agents,
  onClose,
}: ChatDrawerProps) {
  const [conversations, setConversations] = useState<ConversationSummary[]>(initialConversations);
  const [activeId, setActiveId] = useState<string | null>(initialActiveId);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(
    () => initialConversations.find((item) => item.id === initialActiveId)?.agentId ?? null,
  );
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [hasModelConfig, setHasModelConfig] = useState(modelConfigured !== false);
  const [loaded, setLoaded] = useState(initialLoaded);
  const [loadingList, setLoadingList] = useState(!initialLoaded);
  const [listError, setListError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [toolCalls, setToolCalls] = useState<ToolCallStatus[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [contextNotice, setContextNotice] = useState<ContextNotice | null>(initialContext);
  const [exporting, setExporting] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  // 窄屏（≤820px）会话列表默认折叠，桌面端由 CSS 常显
  const [sideOpen, setSideOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const detailSeqRef = useRef(0);

  const requestClose = useCallback((): void => {
    // 生成中关闭抽屉等同停止生成：中止请求，服务端按 D-025 保留已生成非空部分
    abortRef.current?.abort();
    onClose();
  }, [onClose]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages, streaming, toolCalls]);

  // 打开期间：锁背景滚动、初始焦点移入关闭按钮、Esc 关闭、Tab 焦点圈闭（文档级监听，焦点落到抽屉外也拉回）；
  // 卸载（关闭或导航离开）时中止在途生成并恢复滚动
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();
    const focusesInside = (target: EventTarget | null): boolean => {
      const root = dialogRef.current;
      return Boolean(root && target instanceof Node && root.contains(target));
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // 重命名输入框内的 Esc 只取消重命名（由输入框自身处理）；React 根也在 document 上，stopPropagation 拦不住同节点监听
        if (event.target instanceof Element && event.target.closest('.conv-rename')) return;
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.offsetParent !== null,
      );
      if (focusables.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !focusesInside(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !focusesInside(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (event: FocusEvent): void => {
      if (focusesInside(event.target)) return;
      closeBtnRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      abortRef.current?.abort();
    };
  }, [requestClose]);

  const loadDetail = useCallback(async (id: string): Promise<void> => {
    const seq = (detailSeqRef.current += 1);
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (seq !== detailSeqRef.current) return;
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      if (!res.ok) {
        setMessages([]);
        setContextNotice(null);
        // 详情失败不静默：404 提示会话已删除，其余按服务不可用提示（D-035）
        setError(res.status === 404 ? ERROR_TEXT.NOT_FOUND : '服务暂时不可用，请稍后重试');
        return;
      }
      const data = (await res.json()) as {
        conversation: ConversationSummary;
        messages: ChatMessage[];
        context?: unknown;
      };
      // 快速切换会话时丢弃过期响应，避免旧会话详情覆盖当前会话
      if (seq !== detailSeqRef.current) return;
      setMessages(data.messages);
      setContextNotice(parseContextNotice(data.context));
      setConversations((prev) => {
        const exists = prev.some((item) => item.id === data.conversation.id);
        const next = exists
          ? prev.map((item) => (item.id === data.conversation.id ? data.conversation : item))
          : [data.conversation, ...prev];
        return sortConversations(next);
      });
    } catch {
      setError('服务暂时不可用，请稍后重试');
    }
  }, []);

  // 首页打开抽屉时客户端拉取会话列表（/chat 直达已 SSR 预取，initialLoaded=true 不触发）
  useEffect(() => {
    if (initialLoaded) return;
    let cancelled = false;
    setLoadingList(true);
    setListError(null);
    (async () => {
      try {
        const res = await fetch('/api/conversations', { credentials: 'same-origin', cache: 'no-store' });
        if (res.status === 401) {
          redirectToLogin('/chat');
          return;
        }
        if (!res.ok) throw new Error('list failed');
        const data = (await res.json().catch(() => ({}))) as { conversations?: ConversationSummary[] };
        if (cancelled) return;
        const list = sortConversations(data.conversations ?? []);
        setConversations(list);
        setLoaded(true);
        setLoadingList(false);
        if (list.length > 0 && !activeId) {
          setActiveId(list[0].id);
          setSelectedAgentId(list[0].agentId);
          await loadDetail(list[0].id);
        }
      } catch {
        if (!cancelled) {
          setLoadingList(false);
          setListError('会话列表加载失败，请重试');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // 仅按预取标记与重试键重新拉取；把 activeId/loadDetail 纳入依赖会导致切换会话时重复拉取列表
  }, [initialLoaded, reloadKey]);

  function syncUrl(nextId: string | null): void {
    if (typeof window === 'undefined') return;
    if (window.location.pathname !== '/chat') return;
    window.history.replaceState(null, '', nextId ? `/chat?c=${encodeURIComponent(nextId)}` : '/chat');
  }

  function retryLoad(): void {
    setListError(null);
    setLoaded(false);
    setReloadKey((value) => value + 1);
  }

  async function selectConversation(id: string): Promise<void> {
    if (streaming || id === activeId) return;
    setActiveId(id);
    const target = conversations.find((item) => item.id === id);
    if (target) setSelectedAgentId(target.agentId);
    setError(null);
    setExportNotice(null);
    setRenamingId(null);
    syncUrl(id);
    await loadDetail(id);
  }

  async function createConversation(agentId?: string): Promise<void> {
    if (streaming) return;
    setError(null);
    setExportNotice(null);
    const targetAgentId = agentId ?? currentAgentId ?? undefined;
    try {
      const res = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(targetAgentId ? { agentId: targetAgentId } : {}),
      });
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { code?: string; conversation?: ConversationSummary };
      if (!res.ok || !data.conversation) {
        setError(errorText(data.code, '创建会话没成功，稍后再试一次。'));
        return;
      }
      const created = data.conversation;
      // 使在途的旧详情请求作废，避免旧会话消息覆盖新会话的空消息区
      detailSeqRef.current += 1;
      setSelectedAgentId(created.agentId);
      setConversations((prev) => [created, ...prev]);
      setActiveId(created.id);
      setMessages([]);
      setContextNotice(null);
      setRenamingId(null);
      syncUrl(created.id);
      inputRef.current?.focus();
    } catch {
      setError('网络错误，请稍后再试');
    }
  }

  /** 切换助手（D-046 / AI交互模式）：不修改既有会话归属，直接新建该助手的会话；旧会话保留在列表。 */
  async function selectAgent(agent: AgentSummary): Promise<void> {
    if (streaming) return;
    if (activeId && activeConversation?.agentId === agent.id) {
      setSelectedAgentId(agent.id);
      inputRef.current?.focus();
      return;
    }
    await createConversation(agent.id);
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
        setError(errorText(data.code, '重命名没成功，稍后再试一次。'));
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
        setError('删除会话没成功，稍后再试一次。');
        return;
      }
      const remaining = conversations.filter((item) => item.id !== id);
      setConversations(remaining);
      if (activeId === id) {
        const next = remaining[0] ?? null;
        detailSeqRef.current += 1;
        setActiveId(next?.id ?? null);
        if (next) setSelectedAgentId(next.agentId);
        setMessages([]);
        setContextNotice(null);
        syncUrl(next?.id ?? null);
        if (next) await loadDetail(next.id);
      }
    } catch {
      setError('网络错误，请稍后再试');
    }
  }

  /** 导出当前会话为 Markdown（D-062）：本地 Blob 下载并展示状态提示。 */
  async function exportActiveConversation(): Promise<void> {
    if (!activeId) return;
    setExportNotice(null);
    setExporting(true);
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(activeId)}/export`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { code?: string };
        setError(errorText(data.code, '导出会话没成功，稍后再试一次。'));
        return;
      }
      const data = (await res.json()) as { filename?: string; markdown?: string };
      if (!data.filename || typeof data.markdown !== 'string') {
        setError('导出会话没成功，稍后再试一次。');
        return;
      }
      downloadBlob(data.filename, data.markdown, 'text/markdown;charset=utf-8');
      setExportNotice(`已导出会话：${data.filename}`);
    } catch {
      setError('网络错误，请稍后再试');
    } finally {
      setExporting(false);
    }
  }

  /** 导出当前空间全部会话（D-062）：下载整包 JSON。 */
  async function exportAllConversations(): Promise<void> {
    setExportNotice(null);
    setExporting(true);
    try {
      const res = await fetch('/api/conversations/export', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { code?: string };
        setError(errorText(data.code, '导出全部会话没成功，稍后再试一次。'));
        return;
      }
      const data = (await res.json()) as {
        generatedAt?: string;
        summary?: { conversations?: number; messages?: number };
        files?: unknown[];
      };
      if (!data.generatedAt || !Array.isArray(data.files)) {
        setError('导出全部会话没成功，稍后再试一次。');
        return;
      }
      const stamp = data.generatedAt.replace(/[:.]/g, '-');
      downloadBlob(`conversations-${stamp}.json`, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
      setExportNotice(
        `已导出全部会话（${data.summary?.conversations ?? 0} 个会话，${data.summary?.messages ?? 0} 条消息）`,
      );
    } catch {
      setError('网络错误，请稍后再试');
    } finally {
      setExporting(false);
    }
  }

  async function syncAfterAbort(id: string, expectedText: string): Promise<void> {
    // 服务端在中止后落库已生成部分：轮询窗口放宽到约 4 秒，并校验末尾 assistant 消息以已收到文本开头，
    // 避免高负载下短暂读到未落库完成的旧列表就提前结束同步
    for (let attempt = 0; attempt < 25; attempt += 1) {
      await sleep(150);
      try {
        const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (res.status === 401) {
          redirectToLogin('/chat');
          return;
        }
        if (!res.ok) continue;
        const data = (await res.json()) as {
          conversation: ConversationSummary;
          messages: ChatMessage[];
          context?: unknown;
        };
        const last = data.messages[data.messages.length - 1];
        const synced =
          expectedText.length === 0 ||
          (last?.role === 'assistant' && last.content.startsWith(expectedText));
        if (synced) {
          setMessages(data.messages);
          setContextNotice(parseContextNotice(data.context));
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

  /** 提交写入工具确认（D-059）：成功后不直接改状态，等待 SSE tool_call / tool_result 推进。 */
  async function decideTool(confirmationId: string, decision: 'approve' | 'deny'): Promise<void> {
    if (!activeId) return;
    setToolCalls((prev) =>
      prev.map((item) => (item.confirmationId === confirmationId ? { ...item, submitting: true } : item)),
    );
    const resetSubmitting = (): void => {
      setToolCalls((prev) =>
        prev.map((item) => (item.confirmationId === confirmationId ? { ...item, submitting: false } : item)),
      );
    };
    try {
      const res = await fetch(
        `/api/conversations/${encodeURIComponent(activeId)}/tool-confirmations/${encodeURIComponent(confirmationId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ decision }),
        },
      );
      if (res.status === 401) {
        redirectToLogin('/chat');
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { code?: string };
        setError(errorText(data.code, '提交确认没成功，稍后再试一次。'));
        resetSubmitting();
      }
    } catch {
      setError('网络错误，请稍后再试');
      resetSubmitting();
    }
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
    setToolCalls([]);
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
        setError(errorText(data.code, '发送没成功，稍后再试一次。'));
        if (data.code === 'MODEL_NOT_CONFIGURED') {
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
        } else if (event === 'tool_confirmation') {
          const id = typeof data.id === 'string' ? data.id : '';
          const confirmationId = typeof data.confirmationId === 'string' ? data.confirmationId : '';
          const name = typeof data.name === 'string' ? data.name : '';
          const args = typeof data.arguments === 'string' ? data.arguments : '';
          if (id && name && confirmationId) {
            setToolCalls((prev) =>
              prev.some((item) => item.id === id)
                ? prev.map((item) =>
                    item.id === id
                      ? { ...item, name, confirmationId, arguments: args, status: 'confirming' }
                      : item,
                  )
                : [...prev, { id, name, status: 'confirming', confirmationId, arguments: args }],
            );
          }
        } else if (event === 'tool_call') {
          const id = typeof data.id === 'string' ? data.id : '';
          const name = typeof data.name === 'string' ? data.name : '';
          const args = typeof data.arguments === 'string' ? data.arguments : '';
          if (id && name) {
            setToolCalls((prev) =>
              prev.some((item) => item.id === id)
                ? prev.map((item) => (item.id === id ? { ...item, name, status: 'running' } : item))
                : [...prev, { id, name, status: 'running', arguments: args }],
            );
          }
        } else if (event === 'tool_result') {
          const id = typeof data.id === 'string' ? data.id : '';
          const ok = data.ok === true;
          const reason = typeof data.reason === 'string' ? data.reason : '';
          const nextStatus: ToolStatus =
            reason === 'denied' ? 'denied' : reason === 'timeout' ? 'expired' : ok ? 'done' : 'failed';
          if (id) {
            setToolCalls((prev) =>
              prev.map((item) => (item.id === id ? { ...item, status: nextStatus, submitting: false } : item)),
            );
          }
        } else if (event === 'done') {
          gotDone = true;
          const message = data.message as ChatMessage | undefined;
          const conversation = data.conversation as ConversationSummary | undefined;
          setContextNotice(parseContextNotice(data.context));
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
          setError(errorText(code, typeof data.message === 'string' ? data.message : '生成没成功，稍后再试一次。'));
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
        setError(NETWORK_ERROR_TEXT);
        await sleep(150);
        await loadDetail(conversationId);
      }
    } finally {
      sendingRef.current = false;
      setStreaming(false);
      setToolCalls([]);
      abortRef.current = null;
      if (gotDone) inputRef.current?.focus();
    }
  }

  function stopGeneration(): void {
    abortRef.current?.abort();
  }

  const activeConversation = conversations.find((item) => item.id === activeId) ?? null;
  const activeAgent =
    agents.find((agent) => agent.id === activeConversation?.agentId) ??
    agents.find((agent) => agent.id === selectedAgentId) ??
    agents.find((agent) => agent.isDefault) ??
    agents[0] ??
    null;
  const currentAgentId = activeConversation?.agentId ?? activeAgent?.id ?? null;
  const configMissing = !hasModelConfig;
  const labelledBy = activeId && activeConversation ? 'chat-drawer-conv-title' : 'chat-drawer-title';

  return (
    <div className="drawer-root">
      <div className="drawer-backdrop" aria-hidden="true" onClick={requestClose} />
      <aside
        ref={dialogRef}
        id="chat-drawer"
        className="chat-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        <header className="drawer-head">
          <div className="drawer-head-title">
            <h2 id="chat-drawer-title">对话中心</h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="drawer-close"
            aria-label="关闭对话"
            onClick={requestClose}
          >
            ×
          </button>
        </header>

        <div className="chat-shell">
          <aside className={`chat-side${sideOpen ? ' is-open' : ''}`} aria-label="会话列表">
            <div className="chat-side-head">
              <span className="chat-side-title">会话</span>
              <button
                type="button"
                className="chat-side-toggle"
                aria-expanded={sideOpen}
                aria-controls="chat-side-body"
                onClick={() => setSideOpen((open) => !open)}
              >
                {sideOpen ? '收起会话列表' : `会话列表（${conversations.length}）`}
              </button>
              <span className="chat-side-actions">
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => void createConversation()}
                  disabled={streaming}
                >
                  新建会话
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  onClick={() => void exportAllConversations()}
                  disabled={exporting || streaming || conversations.length === 0}
                >
                  {exporting ? '正在导出…' : '导出全部会话'}
                </button>
              </span>
            </div>
            <div id="chat-side-body" className="chat-side-body">
              {conversations.length === 0 ? (
                <p className="chat-side-empty">{loadingList ? '正在加载会话…' : '还没有会话。'}</p>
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
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.stopPropagation();
                            setRenamingId(null);
                          }
                        }}
                      >
                        <input
                          aria-label="会话标题"
                          value={renameValue}
                          maxLength={100}
                          autoFocus
                          onChange={(event) => setRenameValue(event.target.value)}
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
                          title={`${conversation.agent?.name ?? ''} · ${conversation.title}`}
                          disabled={streaming}
                        >
                          <span className="conv-agent" aria-hidden="true">
                            {conversation.agent?.emoji ?? '💬'}
                          </span>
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
            </div>
          </aside>

          <section className="chat-main" aria-label="对话">
            {agents.length > 0 ? (
              <div className="agent-bar" role="group" aria-label="选择助手">
                {agents.map((agent) => {
                  const isActive = currentAgentId === agent.id;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      className={`agent-chip${isActive ? ' is-active' : ''}`}
                      data-agent-slug={agent.slug}
                      aria-pressed={isActive}
                      title={agent.theme}
                      disabled={streaming}
                      onClick={() => void selectAgent(agent)}
                    >
                      <span className="agent-chip-emoji" aria-hidden="true">
                        {agent.emoji}
                      </span>
                      <span className="agent-chip-name">{agent.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
            {configMissing ? (
              <div className="notice chat-notice" role="status">
                {MODEL_UNCONFIGURED_HINT}
              </div>
            ) : null}
            {error ? (
              <div className="notice notice--error chat-notice" role="alert">
                {error}
              </div>
            ) : null}
            {exportNotice ? (
              <div className="notice chat-notice" role="status">
                {exportNotice}
              </div>
            ) : null}
            {contextNotice ? (
              <div className="notice chat-context-notice" role="status">
                {describeContextNotice(contextNotice)}
              </div>
            ) : null}

            {!loaded && loadingList ? (
              <div className="chat-empty">
                <div>
                  <p>正在加载会话…</p>
                </div>
              </div>
            ) : listError ? (
              <div className="chat-empty">
                <div>
                  <p>{listError}</p>
                  <button type="button" className="btn" onClick={retryLoad}>
                    重试
                  </button>
                </div>
              </div>
            ) : activeId ? (
              <>
                <header className="chat-head">
                  <h1 id="chat-drawer-conv-title">{activeConversation?.title ?? '会话'}</h1>
                  <span className="chat-head-actions">
                    {activeAgent ? (
                      <span className="chat-agent-tag">
                        {activeAgent.emoji} {activeAgent.name}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => void exportActiveConversation()}
                      disabled={exporting || streaming}
                    >
                      {exporting ? '正在导出…' : '导出会话'}
                    </button>
                  </span>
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
                        <span className="msg-role">
                          {message.role === 'user' ? '你' : activeAgent?.emoji ?? 'AI'}
                        </span>
                        <div className="msg-content">
                          <p className={`msg-body${isStreamingTail ? ' msg-cursor' : ''}`}>{message.content}</p>
                          {!isStreamingTail && message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0 ? (
                            <ul className="tool-status tool-status--history" aria-label="历史工具调用">
                              {message.toolCalls.map((tool) => {
                                const status = historyToolStatus(tool.status);
                                return (
                                  <li
                                    key={`${message.id}-${tool.id}`}
                                    className={`tool-status-item tool-status-item--${status}`}
                                    data-tool-name={tool.name}
                                    data-tool-status={tool.status}
                                  >
                                    <span className="tool-status-dot" aria-hidden="true" />
                                    <span className="tool-status-text">
                                      {toolStatusText(status)}：{toolLabel(tool.name)}
                                      {tool.summary ? ` · ${tool.summary}` : ''}
                                    </span>
                                    {tool.arguments.trim() ? (
                                      <span className="tool-history-preview">{toolPreview(tool.arguments)}</span>
                                    ) : null}
                                  </li>
                                );
                              })}
                            </ul>
                          ) : null}
                          {isStreamingTail && toolCalls.length > 0 ? (
                            <ul className="tool-status" aria-label="工具调用">
                              {toolCalls.map((tool) => (
                                <li
                                  key={tool.id}
                                  className={`tool-status-item tool-status-item--${tool.status}`}
                                  data-tool-name={tool.name}
                                >
                                  <span className="tool-status-dot" aria-hidden="true" />
                                  <span className="tool-status-text">
                                    {toolStatusText(tool.status)}：{toolLabel(tool.name)}
                                  </span>
                                  {tool.status === 'confirming' && tool.confirmationId ? (
                                    <div className="tool-confirm">
                                      <p className="tool-confirm-preview">{toolPreview(tool.arguments)}</p>
                                      <div className="tool-confirm-actions">
                                        <button
                                          type="button"
                                          className="btn btn--small tool-confirm-btn"
                                          disabled={tool.submitting === true}
                                          onClick={() => void decideTool(tool.confirmationId!, 'approve')}
                                        >
                                          允许
                                        </button>
                                        <button
                                          type="button"
                                          className="btn btn--small btn--ghost tool-confirm-btn"
                                          disabled={tool.submitting === true}
                                          onClick={() => void decideTool(tool.confirmationId!, 'deny')}
                                        >
                                          拒绝
                                        </button>
                                      </div>
                                    </div>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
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
                    placeholder={configMissing ? '模型服务尚未配置' : '输入消息，Enter 发送，Shift+Enter 换行'}
                    value={input}
                    maxLength={8000}
                    rows={2}
                    disabled={configMissing || streaming}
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
                        disabled={configMissing || input.trim().length === 0}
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
      </aside>
    </div>
  );
}
