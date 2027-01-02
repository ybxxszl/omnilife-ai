'use client';

import { createContext, useCallback, useContext, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { CONFIRM_CANCEL_LABEL, type ConfirmCopy } from '@/lib/confirm-texts';
import { useFocusTrap } from '@/lib/use-focus-trap';

export interface ConfirmOptions extends ConfirmCopy {
  cancelLabel?: string;
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/** 取确认函数：`if (!(await confirm(deleteXConfirm()))) return;`。必须在 ConfirmProvider 内使用。 */
export function useConfirm(): ConfirmFn {
  const context = useContext(ConfirmContext);
  if (!context) throw new Error('useConfirm 必须在 ConfirmProvider 内使用');
  return context;
}

interface PendingConfirm {
  options: ConfirmOptions;
  resolve: (ok: boolean) => void;
}

/**
 * 全局确认对话框 Provider（F-03）：替代浏览器原生 confirm，夜读风格模态。
 * 同一时刻只渲染一个确认框；后到的调用直接返回 false（不排队、不覆盖）。
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);

  const confirm = useCallback<ConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      if (pendingRef.current) {
        resolve(false);
        return;
      }
      const entry: PendingConfirm = { options, resolve };
      pendingRef.current = entry;
      setPending(entry);
    });
  }, []);

  const settle = useCallback((ok: boolean) => {
    const current = pendingRef.current;
    if (!current) return;
    pendingRef.current = null;
    setPending(null);
    current.resolve(ok);
  }, []);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending ? (
        <ConfirmDialog options={pending.options} onCancel={() => settle(false)} onAccept={() => settle(true)} />
      ) : null}
    </ConfirmContext.Provider>
  );
}

function ConfirmDialog({
  options,
  onCancel,
  onAccept,
}: {
  options: ConfirmOptions;
  onCancel(): void;
  onAccept(): void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  // 初始焦点放在「取消」（危险操作的安全默认）；捕获阶段圈闭，Esc 只关确认框不关下面的抽屉
  useFocusTrap(dialogRef, {
    onEscape: onCancel,
    initialFocusRef: cancelRef,
    restoreFocus: true,
    capture: true,
  });
  const danger = options.danger !== false;

  return (
    <div className="confirm-root">
      <div className="confirm-backdrop" aria-hidden="true" onClick={onCancel} />
      <div
        ref={dialogRef}
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-body"
        tabIndex={-1}
      >
        <h2 id="confirm-dialog-title" className="confirm-title">
          {options.title}
        </h2>
        <p id="confirm-dialog-body" className="confirm-body">
          {options.body}
        </p>
        <div className="confirm-actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn btn--ghost confirm-cancel"
            data-confirm-cancel
            onClick={onCancel}
          >
            {options.cancelLabel ?? CONFIRM_CANCEL_LABEL}
          </button>
          <button
            type="button"
            className={danger ? 'btn btn--danger-solid confirm-accept' : 'btn confirm-accept'}
            data-confirm-accept
            onClick={onAccept}
          >
            {options.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
