'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';

import { BrandMark } from '@/components/BrandMark';
import type { AgentSummary, ChatMessage, ConversationSummary } from '@/lib/server-api';
import { ChatDrawer } from './chat/ChatDrawer';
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
  /** 会话列表与首条会话详情是否已由服务端预取。 */
  initialLoaded: boolean;
  initialConversations: ConversationSummary[];
  initialActiveId: string | null;
  initialMessages: ChatMessage[];
}

export function HomeView({
  username,
  workspace,
  modelConfigured,
  agents,
  initialOpen,
  initialMemoryOpen = false,
  initialLoaded,
  initialConversations,
  initialActiveId,
  initialMessages,
}: HomeViewProps) {
  const [chatOpen, setChatOpen] = useState(initialOpen);
  const [memoryOpen, setMemoryOpen] = useState(initialMemoryOpen);
  // SSR 预取的会话快照只用于首次打开；关闭后再次打开时改为客户端重新拉取，避免显示旧数据
  const [snapshotUsable, setSnapshotUsable] = useState(initialLoaded);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const navTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(initialOpen);
  const lastMemoryTriggerRef = useRef<HTMLElement | null>(null);
  const memoryNavTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasMemoryOpenRef = useRef(initialMemoryOpen);

  const initial = username.trim().charAt(0) || '?';

  const openChat = (event: ReactMouseEvent<HTMLElement>): void => {
    lastTriggerRef.current = event.currentTarget;
    setMemoryOpen(false);
    setChatOpen(true);
  };

  const closeChat = useCallback((): void => {
    if (typeof window !== 'undefined' && window.location.pathname === '/chat') {
      window.history.replaceState(null, '', '/');
    }
    setSnapshotUsable(false);
    setChatOpen(false);
  }, []);

  const openMemory = (event: ReactMouseEvent<HTMLElement>): void => {
    lastMemoryTriggerRef.current = event.currentTarget;
    if (typeof window !== 'undefined' && window.location.pathname === '/chat') {
      window.history.replaceState(null, '', '/');
    }
    setSnapshotUsable(false);
    setChatOpen(false);
    setMemoryOpen(true);
  };

  const closeMemory = useCallback((): void => {
    if (typeof window !== 'undefined' && window.location.pathname === '/memory') {
      window.history.replaceState(null, '', '/');
    }
    setMemoryOpen(false);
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
        hidden={chatOpen || memoryOpen}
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
          modelConfigured={modelConfigured}
          agents={agents}
          onClose={closeChat}
        />
      ) : null}

      {memoryOpen ? <MemoryDrawer agents={agents} onClose={closeMemory} /> : null}
    </main>
  );
}
