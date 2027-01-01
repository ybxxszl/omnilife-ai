'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import { memoryRequest } from '@/lib/memory-client';
import type { ToolCatalog } from '@/lib/manage-types';
import { AgentsPanel } from './AgentsPanel';
import { McpPanel } from './McpPanel';
import { ScheduledTasksPanel } from './ScheduledTasksPanel';
import { SkillsPanel } from './SkillsPanel';
import { ToolPolicyPanel } from './ToolPolicyPanel';

const TABS = [
  { key: 'agents', label: '助手' },
  { key: 'skills', label: '技能' },
  { key: 'tools', label: '工具授权' },
  { key: 'mcp', label: 'MCP 服务' },
  { key: 'tasks', label: '定时任务' },
] as const;

type ManageTab = (typeof TABS)[number]['key'];

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ManageDrawerProps {
  onClose(): void;
  onAgentsRefresh(): Promise<void>;
}

export function ManageDrawer({ onClose, onAgentsRefresh }: ManageDrawerProps) {
  const [activeTab, setActiveTab] = useState<ManageTab>('agents');
  const [policyRequest, setPolicyRequest] = useState<{ agentId: string; seq: number } | null>(null);
  const [mcpEnabled, setMcpEnabled] = useState<boolean | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const requestClose = useCallback((): void => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await memoryRequest<ToolCatalog>('/api/tools');
        if (cancelled) return;
        setMcpEnabled(typeof data.mcpEnabled === 'boolean' ? data.mcpEnabled : null);
      } catch {
        // 开关状态未知时按已开启渲染，不显示误导性提示
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
    };
  }, [requestClose]);

  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextKey = TABS[nextIndex].key;
    setActiveTab(nextKey);
    tabRefs.current[nextKey]?.focus();
  }

  function openPolicy(agentId: string): void {
    setPolicyRequest((prev) => ({ agentId, seq: (prev?.seq ?? 0) + 1 }));
    setActiveTab('tools');
  }

  return (
    <div className="drawer-root">
      <div className="drawer-backdrop" aria-hidden="true" onClick={requestClose} />
      <aside
        ref={dialogRef}
        id="manage-drawer"
        className="memory-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="manage-drawer-title"
        tabIndex={-1}
      >
        <header className="drawer-head">
          <div className="drawer-head-title">
            <p className="overline">OmniLife AI</p>
            <h2 id="manage-drawer-title">平台管理</h2>
            <p className="memory-subtitle">助手、技能、工具授权、MCP 服务与定时任务，都在这里打理。</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="drawer-close"
            aria-label="关闭平台管理"
            onClick={requestClose}
          >
            ×
          </button>
        </header>

        <div className="memory-tabs" role="tablist" aria-label="平台管理分区">
          {TABS.map((tab, index) => {
            const selected = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                ref={(element) => {
                  tabRefs.current[tab.key] = element;
                }}
                type="button"
                role="tab"
                id={`manage-tab-${tab.key}`}
                className={`memory-tab${selected ? ' is-active' : ''}`}
                aria-selected={selected}
                aria-controls={`manage-panel-${tab.key}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.key)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div
          id={`manage-panel-${activeTab}`}
          className="memory-body"
          role="tabpanel"
          aria-labelledby={`manage-tab-${activeTab}`}
        >
          {activeTab === 'agents' ? (
            <AgentsPanel onAgentsRefresh={onAgentsRefresh} onOpenPolicy={openPolicy} />
          ) : null}
          {activeTab === 'skills' ? <SkillsPanel /> : null}
          {activeTab === 'tools' ? (
            <ToolPolicyPanel focusAgentId={policyRequest?.agentId ?? null} focusSeq={policyRequest?.seq ?? 0} />
          ) : null}
          {activeTab === 'mcp' ? <McpPanel mcpEnabled={mcpEnabled} /> : null}
          {activeTab === 'tasks' ? <ScheduledTasksPanel /> : null}
        </div>
      </aside>
    </div>
  );
}
