"use client";

import { useRef } from "react";

/**
 * Radix returns focus only to its own Trigger. A dialog opened from state would
 * leave focus on `body`, so remember the opener and put focus back on it.
 */
export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    remember() {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    restore(event: Event) {
      const element = opener.current;
      if (!element || element === document.body || !element.isConnected) return;
      event.preventDefault();
      element.focus();
    },
  };
}
