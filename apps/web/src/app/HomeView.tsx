'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';

import { BrandMark } from '@/components/BrandMark';
import { redirectToLogin } from '@/lib/memory-client';
import type { AgentSummary, ChatMessage, ConversationSummary } from '@/lib/server-api';
import type { ContextNotice } from '@/lib/chat-context';
import { ChatDrawer } from './chat/ChatDrawer';
import { InboxDrawer } from './inbox/InboxDrawer';
import { ManageDrawer } from './manage/ManageDrawer';
import { MemoryDrawer } from './memory/MemoryDrawer';
import { LogoutButton } from './LogoutButton';

export interface HomeViewProps {
  username: string;
  workspace: { id: string; name: string };
  /** 模型服务是否已配置：null 表示未知（按已配置渲染）。 */
  modelConfigured: boolean | null;
  /** 当前空间的启用助手（按排序）；用于对话抽屉的助手选择器与记忆管理。 */
  agents: AgentSummary[];
  /** 初始是否展开对话抽屉（/chat 直达为 true；首页 / 为 false）。 */
  initialOpen: boolean;
  /** 初始是否展开记忆管理抽屉（/memory 直达为 true）。 */
  initialMemoryOpen?: boolean;
  /** 初始是否展开平台管理抽屉（/manage 直达为 true）。 */
  initialManageOpen?: boolean;
  /** 初始是否展开收件箱抽屉（/inbox 直达为 true，D-065）。 */
  initialInboxOpen?: boolean;
  /** 会话列表与首条会话详情是否已由服务端预取。 */
  initialLoaded: boolean;
  initialConversations: ConversationSummary[];
  initialActiveId: string | null;
  initialMessages: ChatMessage[];
  /** 首条会话详情的上下文提示（D-064）；无裁剪时为 null。 */
  initialContext?: ContextNotice | null;
}

export function HomeView({
  username,
  workspace,
  modelConfigured,
  agents,
  initialOpen,
  initialMemoryOpen = false,
  initialManageOpen = false,
  initialInboxOpen = false,
  initialLoaded,
  initialConversations,
  initialActiveId,
  initialMessages,
  initialContext = null,
}: HomeViewProps) {
  const [chatOpen, setChatOpen] = useState(initialOpen);
  const [memoryOpen, setMemoryOpen] = useState(initialMemoryOpen);
  const [manageOpen, setManageOpen] = useState(initialManageOpen);
  const [inboxOpen, setInboxOpen] = useState(initialInboxOpen);
  const [unreadCount, setUnreadCount] = useState(0);
  // 助手列表在平台管理里增删改/启停后由客户端刷新，对话与记忆抽屉共用同一份
  const [agentList, setAgentList] = useState<AgentSummary[]>(agents);
  // SSR 预取的会话快照只用于首次打开；关闭后再次打开时改为客户端重新拉取，避免显示旧数据
  const [snapshotUsable, setSnapshotUsable] = useState(initialLoaded);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const navTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(initialOpen);
  const lastMemoryTriggerRef = useRef<HTMLElement | null>(null);
  const memoryNavTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasMemoryOpenRef = useRef(initialMemoryOpen);
  const lastManageTriggerRef = useRef<HTMLElement | null>(null);
  const manageNavTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasManageOpenRef = useRef(initialManageOpen);
  const lastInboxTriggerRef = useRef<HTMLElement | null>(null);
  const inboxNavTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasInboxOpenRef = useRef(initialInboxOpen);

  const initial = username.trim().charAt(0) || '?';

  const openChat = (event: ReactMouseEvent<HTMLElement>): void => {
    lastTriggerRef.current = event.currentTarget;
    if (
      typeof window !== 'undefined' &&
      (window.location.pathname === '/memory' || window.location.pathname === '/manage' || window.location.pathname === '/inbox')
    ) {
      window.history.replaceState(null, '', '/');
    }
    setMemoryOpen(false);
    setManageOpen(false);
    setInboxOpen(false);
    setChatOpen(true);
  };

  const refreshUnread = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch('/api/inbox/unread-count', { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { unreadCount?: number };
      if (typeof data.unreadCount === 'number') setUnreadCount(data.unreadCount);
    } catch {
      // 未读数加载失败不打断首页
    }
  }, []);

  const closeChat = useCallback((): void => {
    if (typeof window !== 'undefined' && window.location.pathname === '/chat') {
      window.history.replaceState(null, '', '/');
    }
    setSnapshotUsable(false);
    setChatOpen(false);
    void refreshUnread();
  }, [refreshUnread]);

  const openMemory = (event: ReactMouseEvent<HTMLElement>): void => {
    lastMemoryTriggerRef.current = event.currentTarget;
    if (
      typeof window !== 'undefined' &&
      (window.location.pathname === '/chat' || window.location.pathname === '/manage' || window.location.pathname === '/inbox')
    ) {
      window.history.replaceState(null, '', '/');
    }
    setSnapshotUsable(false);
    setChatOpen(false);
    setManageOpen(false);
    setInboxOpen(false);
    setMemoryOpen(true);
  };

  const closeMemory = useCallback((): void => {
    if (typeof window !== 'undefined' && window.location.pathname === '/memory') {
      window.history.replaceState(null, '', '/');
    }
    setMemoryOpen(false);
    void refreshUnread();
  }, [refreshUnread]);

  const openManage = (event: ReactMouseEvent<HTMLElement>): void => {
    lastManageTriggerRef.current = event.currentTarget;
    if (
      typeof window !== 'undefined' &&
      (window.location.pathname === '/chat' || window.location.pathname === '/memory' || window.location.pathname === '/inbox')
    ) {
      window.history.replaceState(null, '', '/');
    }
    setSnapshotUsable(false);
    setChatOpen(false);
    setMemoryOpen(false);
    setInboxOpen(false);
    setManageOpen(true);
  };

  const closeManage = useCallback((): void => {
    if (typeof window !== 'undefined' && window.location.pathname === '/manage') {
      window.history.replaceState(null, '', '/');
    }
    setManageOpen(false);
    void refreshUnread();
  }, [refreshUnread]);

  const openInbox = (event: ReactMouseEvent<HTMLElement>): void => {
    lastInboxTriggerRef.current = event.currentTarget;
    if (typeof window !== 'undefined' && (window.location.pathname === '/chat' || window.location.pathname === '/memory' || window.location.pathname === '/manage')) {
      window.history.replaceState(null, '', '/');
    }
    setSnapshotUsable(false);
    setChatOpen(false);
    setMemoryOpen(false);
    setManageOpen(false);
    setInboxOpen(true);
  };

  const closeInbox = useCallback((): void => {
    if (typeof window !== 'undefined' && window.location.pathname === '/inbox') {
      window.history.replaceState(null, '', '/');
    }
    setInboxOpen(false);
  }, []);

  // 收件箱未读数：首页加载与窗口重新聚焦时拉取；关闭其他抽屉与收件箱内操作后也会刷新
  useEffect(() => {
    void refreshUnread();
    const onFocus = (): void => {
      void refreshUnread();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshUnread]);

  const refreshAgents = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch('/api/agents', { credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401) {
        redirectToLogin();
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as { agents?: AgentSummary[] };
      if (Array.isArray(data.agents)) setAgentList(data.agents);
    } catch {
      // 刷新失败不打断管理操作，下次重新打开页面会拿到最新列表
    }
  }, []);

  // 关闭抽屉后把焦点归还给触发元素；/chat 直达无触发元素时回退到顶栏「对话中心」按钮
  useEffect(() => {
    if (wasOpenRef.current && !chatOpen) {
      const trigger = lastTriggerRef.current;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      } else {
        navTriggerRef.current?.focus();
      }
    }
    wasOpenRef.current = chatOpen;
  }, [chatOpen]);

  // 记忆管理抽屉关闭后同样归还焦点；/memory 直达回退到顶栏「记忆管理」按钮
  useEffect(() => {
    if (wasMemoryOpenRef.current && !memoryOpen) {
      const trigger = lastMemoryTriggerRef.current;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      } else {
        memoryNavTriggerRef.current?.focus();
      }
    }
    wasMemoryOpenRef.current = memoryOpen;
  }, [memoryOpen]);

  // 平台管理抽屉关闭后同样归还焦点；/manage 直达回退到顶栏「平台管理」按钮
  useEffect(() => {
    if (wasManageOpenRef.current && !manageOpen) {
      const trigger = lastManageTriggerRef.current;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      } else {
        manageNavTriggerRef.current?.focus();
      }
    }
    wasManageOpenRef.current = manageOpen;
  }, [manageOpen]);

  // 收件箱抽屉关闭后归还焦点给触发元素或顶栏「收件箱」按钮
  useEffect(() => {
    if (wasInboxOpenRef.current && !inboxOpen) {
      const trigger = lastInboxTriggerRef.current;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      } else {
        inboxNavTriggerRef.current?.focus();
      }
    }
    wasInboxOpenRef.current = inboxOpen;
  }, [inboxOpen]);

  return (
    <main className="home">
      <nav className="home-nav">
        <div className="brand">
          <BrandMark size={26} />
          <span>
            OmniLife <i>AI</i>
          </span>
        </div>
        <div className="right">
          <button
            ref={navTriggerRef}
            type="button"
            className="nav-link nav-trigger"
            aria-haspopup="dialog"
            aria-expanded={chatOpen}
            aria-controls="chat-drawer"
            onClick={openChat}
          >
            对话中心
          </button>
          <button
            ref={memoryNavTriggerRef}
            type="button"
            className="nav-link memory-trigger"
            aria-haspopup="dialog"
            aria-expanded={memoryOpen}
            aria-controls="memory-drawer"
            onClick={openMemory}
          >
            记忆管理
          </button>
          <button
            ref={manageNavTriggerRef}
            type="button"
            className="nav-link manage-trigger"
            aria-haspopup="dialog"
            aria-expanded={manageOpen}
            aria-controls="manage-drawer"
            onClick={openManage}
          >
            平台管理
          </button>
          <button
            ref={inboxNavTriggerRef}
            type="button"
            className="nav-link inbox-trigger"
            aria-haspopup="dialog"
            aria-expanded={inboxOpen}
            aria-controls="inbox-drawer"
            onClick={openInbox}
          >
            收件箱
            {unreadCount > 0 ? (
              <span className="inbox-badge" aria-label={`${unreadCount} 条未读`}>
                {unreadCount}
              </span>
            ) : null}
          </button>
          <span className="who">
            你好，<b>{username}</b>
          </span>
          <LogoutButton />
        </div>
      </nav>

      <div className="home-main">
        <section className="home-head">
          <p className="overline">Overview — 个人空间概览</p>
          <h1>
            欢迎回来，<em>{username}</em>。
          </h1>
          <p className="sub">今天也由一个安静的空间开始。</p>
        </section>

        <div className="home-grid home-grid--three">
          <div className="entry entry--action">
            <p className="idx">
              <b>01</b> 对话中心
            </p>
            <h2>和 AI 聊聊</h2>
            <p className="desc">创建会话、发送消息，获得流式回复；历史会话安静地保存在你的个人空间里。</p>
            <button
              type="button"
              className="entry-go entry-go--button"
              aria-haspopup="dialog"
              aria-expanded={chatOpen}
              aria-controls="chat-drawer"
              onClick={openChat}
            >
              展开对话 →
            </button>
          </div>

          <article className="entry">
            <p className="idx">
              <b>02</b> 个人空间
            </p>
            <h2>{workspace.name}</h2>
            <p className="desc">你的数据、偏好与能力都归属于这个空间，不必担心它们流向别处。</p>
            <div className="tags">
              <span className="tag">● 当前空间</span>
              <span className="id">ID · {workspace.id}</span>
            </div>
          </article>

          <article className="entry">
            <p className="idx">
              <b>03</b> 账号
            </p>
            <div className="who-row">
              <span className="avatar" aria-hidden="true">
                {initial}
              </span>
              <b>{username}</b>
            </div>
            <dl>
              <div>
                <dt>登录方式</dt>
                <dd>密码登录</dd>
              </div>
              <div>
                <dt>会话状态</dt>
                <dd className="ok">已登录</dd>
              </div>
            </dl>
          </article>

          <div className="entry entry--action">
            <p className="idx">
              <b>04</b> 记忆管理
            </p>
            <h2>记忆与知识</h2>
            <p className="desc">查看和整理助手记住的事：条目、文档、每日日记与知识库，也能预览导入并导出备份。</p>
            <button
              type="button"
              className="entry-go entry-go--button"
              aria-haspopup="dialog"
              aria-expanded={memoryOpen}
              aria-controls="memory-drawer"
              onClick={openMemory}
            >
              打开记忆管理 →
            </button>
          </div>

          <div className="entry entry--action">
            <p className="idx">
              <b>05</b> 平台管理
            </p>
            <h2>助手与能力</h2>
            <p className="desc">管理助手与人格、技能、按助手的工具授权，以及远程 MCP 服务；改完就在对话里生效。</p>
            <button
              type="button"
              className="entry-go entry-go--button"
              aria-haspopup="dialog"
              aria-expanded={manageOpen}
              aria-controls="manage-drawer"
              onClick={openManage}
            >
              打开平台管理 →
            </button>
          </div>
        </div>
      </div>

      <footer className="home-foot">
        <span>OmniLife AI — 生活与工作的全能个人 AI 中枢</span>
        <span>EST. 2026</span>
      </footer>

      <button
        type="button"
        className="chat-fab"
        aria-haspopup="dialog"
        aria-expanded={chatOpen}
        aria-controls="chat-drawer"
        aria-label="打开对话中心"
        hidden={chatOpen || memoryOpen || manageOpen || inboxOpen}
        onClick={openChat}
      >
        <span className="chat-fab-orb" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H8.2L4.5 21.5v-4.1A7.5 7.5 0 0 1 4.8 4.1h7.7A7.5 7.5 0 0 1 20 11.5Z" />
            <path d="M8.6 10.4h6.8M8.6 13.4h4.2" />
          </svg>
        </span>
        <span className="chat-fab-label">对话中心</span>
        <span className="chat-fab-rule" aria-hidden="true" />
        <span className="chat-fab-mark" aria-hidden="true">AI</span>
      </button>

      {chatOpen ? (
        <ChatDrawer
          initialLoaded={snapshotUsable}
          initialConversations={snapshotUsable ? initialConversations : []}
          initialActiveId={snapshotUsable ? initialActiveId : null}
          initialMessages={snapshotUsable ? initialMessages : []}
          initialContext={snapshotUsable ? initialContext : null}
          modelConfigured={modelConfigured}
          agents={agentList}
          onClose={closeChat}
        />
      ) : null}

      {memoryOpen ? <MemoryDrawer agents={agentList} onClose={closeMemory} /> : null}

      {manageOpen ? <ManageDrawer onClose={closeManage} onAgentsRefresh={refreshAgents} /> : null}

      {inboxOpen ? <InboxDrawer onClose={closeInbox} onUnreadChange={setUnreadCount} /> : null}
    </main>
  );
}
