"use client";

import { useEffect, type RefObject } from "react";

const OVERLAY = "[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']";

/**
 * Radix gives focus back only to a dialog's own trigger, and the dialogs of a
 * list are opened from state, a row menu or the bulk bar. When one closes and
 * focus would be left on `body`, this returns it to where it was in the list,
 * or to the list's first control.
 */
export function useFocusAfterDialogs(list: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let last: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remember = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest(OVERLAY)) return;
      // Only what belongs to this list; a dialog of the page header is not ours.
      last = list.current?.contains(target) || target.closest("[role='toolbar']") ? target : null;
    };
    // Dialogs are portals on `body`: react to one leaving.
    const observer = new MutationObserver((records) => {
      const closed = records.some((record) =>
        [...record.removedNodes].some(
          (node) =>
            node instanceof Element &&
            (node.matches("[role='dialog'], [role='alertdialog']") ||
              node.querySelector("[role='dialog'], [role='alertdialog']") !== null),
        ),
      );
      if (!closed || !last) return;
      clearTimeout(timer);
      // After the dialog's own focus handling.
      timer = setTimeout(() => {
        if (!last || document.activeElement !== document.body) return;
        const target = last.isConnected ? last : list.current?.querySelector<HTMLElement>("input, a[href], button");
        target?.focus({ preventScroll: true });
      }, 50);
    });
    document.addEventListener("focusin", remember);
    observer.observe(document.body, { childList: true });
    return () => {
      document.removeEventListener("focusin", remember);
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [list]);
}
