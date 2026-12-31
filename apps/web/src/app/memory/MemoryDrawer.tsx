'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { AgentSummary } from '@/lib/server-api';
import { DailyNotesPanel } from './DailyNotesPanel';
import { DocumentsPanel } from './DocumentsPanel';
import { EntriesPanel } from './EntriesPanel';
import { ImportExportPanel } from './ImportExportPanel';
import { KnowledgePanel } from './KnowledgePanel';
import { ProfilePanel } from './ProfilePanel';

const TABS = [
  { key: 'entries', label: '记忆条目' },
  { key: 'documents', label: '记忆文档' },
  { key: 'daily', label: '每日日记' },
  { key: 'knowledge', label: '知识库' },
  { key: 'profile', label: '用户画像' },
  { key: 'io', label: '导入导出' },
] as const;

type MemoryTab = (typeof TABS)[number]['key'];

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface MemoryDrawerProps {
  agents: AgentSummary[];
  onClose(): void;
}

export function MemoryDrawer({ agents, onClose }: MemoryDrawerProps) {
  const [activeTab, setActiveTab] = useState<MemoryTab>('entries');
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const requestClose = useCallback((): void => {
    onClose();
  }, [onClose]);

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

  return (
    <div className="drawer-root">
      <div className="drawer-backdrop" aria-hidden="true" onClick={requestClose} />
      <aside
        ref={dialogRef}
        id="memory-drawer"
        className="memory-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="memory-drawer-title"
        tabIndex={-1}
      >
        <header className="drawer-head">
          <div className="drawer-head-title">
            <p className="overline">OmniLife AI</p>
            <h2 id="memory-drawer-title">记忆管理</h2>
            <p className="memory-subtitle">条目、文档、日记、知识库、用户画像与导入导出，都在这里安静地收着。</p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="drawer-close"
            aria-label="关闭记忆管理"
            onClick={requestClose}
          >
            ×
          </button>
        </header>

        <div className="memory-tabs" role="tablist" aria-label="记忆管理分区">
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
                id={`memory-tab-${tab.key}`}
                className={`memory-tab${selected ? ' is-active' : ''}`}
                aria-selected={selected}
                aria-controls={`memory-panel-${tab.key}`}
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
          id={`memory-panel-${activeTab}`}
          className="memory-body"
          role="tabpanel"
          aria-labelledby={`memory-tab-${activeTab}`}
        >
          {activeTab === 'entries' ? <EntriesPanel agents={agents} /> : null}
          {activeTab === 'documents' ? <DocumentsPanel agents={agents} /> : null}
          {activeTab === 'daily' ? <DailyNotesPanel agents={agents} /> : null}
          {activeTab === 'knowledge' ? <KnowledgePanel /> : null}
          {activeTab === 'profile' ? <ProfilePanel /> : null}
          {activeTab === 'io' ? <ImportExportPanel /> : null}
        </div>
      </aside>
    </div>
  );
}
