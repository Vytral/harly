"use client";

import { useEffect, type RefObject } from "react";

/**
 * For a horizontally scrolling row of links: keeps the current page in view and
 * marks the row while more is hidden to the right (globals.css fades it).
 */
export function useOverflowFade(ref: RefObject<HTMLElement | null>, currentPath: string) {
  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const mark = () => {
      row.toggleAttribute("data-fade-end", row.scrollWidth - row.clientWidth - row.scrollLeft > 4);
    };
    const current = row.querySelector<HTMLElement>('[aria-current="page"]');
    if (current) {
      const box = row.getBoundingClientRect();
      const item = current.getBoundingClientRect();
      // Only the row scrolls: scrollIntoView would move the page too.
      if (item.right > box.right - 32) row.scrollLeft += item.right - box.right + 32;
      else if (item.left < box.left) row.scrollLeft -= box.left - item.left + 8;
    }
    mark();
    const observer = new ResizeObserver(mark);
    observer.observe(row);
    row.addEventListener("scroll", mark, { passive: true });
    return () => {
      observer.disconnect();
      row.removeEventListener("scroll", mark);
    };
  }, [ref, currentPath]);
}
