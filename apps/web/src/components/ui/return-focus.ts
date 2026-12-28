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
      const active = document.activeElement;
      // A bottom sheet asks to be focused twice; the second time the opener is
      // already behind it and only `body` is left to see.
      if (active instanceof HTMLElement && active !== document.body) opener.current = active;
    },
    restore(event: Event) {
      const element = opener.current;
      if (!element || element === document.body || !element.isConnected) return;
      event.preventDefault();
      element.focus();
    },
  };
}
