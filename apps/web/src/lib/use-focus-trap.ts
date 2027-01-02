'use client';

import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** 可聚焦元素选择器：抽屉与确认对话框共用同一口径。 */
export const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface FocusTrapOptions {
  /** 初始焦点元素；缺省时聚焦容器自身（容器需 `tabIndex={-1}`）。 */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Esc 时的关闭/取消动作；不传则 Esc 不拦截。 */
  onEscape?: () => void;
  /** 命中该选择器的元素上按 Esc 不拦截（交给元素自身处理，如重命名输入框）。 */
  escapeIgnoreSelector?: string;
  /** 是否锁定背景滚动（抽屉用；确认对话框叠在抽屉上时不重复锁定）。 */
  lockScroll?: boolean;
  /** 卸载时是否把焦点归还给打开前的元素（确认对话框用；抽屉由外层页面归还触发元素）。 */
  restoreFocus?: boolean;
  /**
   * 捕获阶段监听并阻断事件传播：用于叠在抽屉之上的模态（确认对话框），
   * 避免外层抽屉的圈闭抢走焦点或把 Esc 当成关闭抽屉。
   */
  capture?: boolean;
}

/**
 * 模态焦点圈闭：初始焦点、Esc、Tab 循环、焦点落到外部时拉回、可选背景滚动锁定与焦点归还。
 * 文档级监听（焦点落到容器外也拉回）；回调经 ref 读取，避免重渲染重装监听把焦点重置。
 */
export function useFocusTrap(rootRef: RefObject<HTMLElement | null>, options: FocusTrapOptions = {}): void {
  const { initialFocusRef, escapeIgnoreSelector, lockScroll = false, restoreFocus = false, capture = false } = options;
  const onEscapeRef = useRef(options.onEscape);
  onEscapeRef.current = options.onEscape;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const previousOverflow = document.body.style.overflow;
    if (lockScroll) document.body.style.overflow = 'hidden';
    const previousActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusInitial = (): void => {
      const target = initialFocusRef?.current ?? root;
      target.focus();
    };
    const focusesInside = (target: EventTarget | null): boolean =>
      Boolean(target instanceof Node && root.contains(target));

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (escapeIgnoreSelector && event.target instanceof Element && event.target.closest(escapeIgnoreSelector)) return;
        const handler = onEscapeRef.current;
        if (!handler) return;
        event.preventDefault();
        if (capture) event.stopPropagation();
        handler();
        return;
      }
      if (event.key !== 'Tab') return;
      if (capture) event.stopPropagation();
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
      if (focusesInside(event.target)) {
        // 嵌套模态：容器内的焦点变化不再传给外层圈闭
        if (capture) event.stopPropagation();
        return;
      }
      if (capture) event.stopPropagation();
      (initialFocusRef?.current ?? root).focus();
    };

    // 先装监听再聚焦：嵌套模态（确认框）初始聚焦时，捕获阶段监听已就位才能阻断外层抽屉把焦点拉回
    document.addEventListener('keydown', onKeyDown, capture);
    document.addEventListener('focusin', onFocusIn, capture);
    focusInitial();
    return () => {
      if (lockScroll) document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown, capture);
      document.removeEventListener('focusin', onFocusIn, capture);
      if (restoreFocus && previousActive && previousActive.isConnected) previousActive.focus();
    };
  }, [rootRef, initialFocusRef, escapeIgnoreSelector, lockScroll, restoreFocus, capture]);
}
