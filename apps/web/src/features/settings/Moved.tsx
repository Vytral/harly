"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";

import { revealSetting } from "./reveal-setting";

/** A quiet row that leads to where something on this page can now be found. */
export function MovedRow({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href as Route}
      className="flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-card)] bg-card-inset px-4 py-3 text-body text-near-ink outline-none hover:bg-row-wash focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-soft-ink" />
    </Link>
  );
}

/**
 * Old links to a card that moved to another page. Only the browser sees what
 * follows the `#`, so it is the browser that forwards them.
 */
export function MovedAnchors({ moved }: { moved: Record<string, string> }) {
  const router = useRouter();
  useEffect(() => {
    const target = moved[window.location.hash.slice(1)];
    if (!target) return;
    const url = new URL(target, window.location.href);
    router.replace(target as Route);
    revealSetting(url.pathname, url.hash.slice(1));
  }, [moved, router]);
  return null;
}
