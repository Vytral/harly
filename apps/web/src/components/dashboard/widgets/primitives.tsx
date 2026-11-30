import Link from "next/link";
import type { Route } from "next";

import { cn } from "@/lib/utils";

/**
 * Widget shell.
 *
 * Was a 24px-radius tile with a two-layer drop shadow , the "card farm" look.
 * Depth in Harly comes from luminance and spacing (DESIGN.md , Shadows), so a
 * tile is now a soft 16px rectangle on a hairline with at most `shadow-soft`.
 * Panels are rectangles; only chips and CTAs are pills.
 */
export const tileClass =
  "rounded-[var(--radius-card)] bg-pure-snow shadow-[var(--shadow-card)]";

export function Tile({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn(tileClass, "flex h-full min-w-0 max-w-full flex-col", className)}>
      {children}
    </div>
  );
}

/** Quiet text link. Ink, not the accent , a "view all" is not a live signal. */
export function TileLink({
  href,
  children,
}: {
  href: Route;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-btn)] bg-card-inset px-2.5 text-[12.5px] font-medium text-near-ink transition-colors hover:bg-soft-kraft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      {children}
    </Link>
  );
}

/**
 * A row inside a widget. Shares the human table's hover wash so a list of
 * people reads the same everywhere in the product.
 */
export function TileRow({
  href,
  className,
  children,
}: {
  href?: Route;
  className?: string;
  children: React.ReactNode;
}) {
  const shell = cn(
    "flex items-center gap-3 px-3 py-2.5 transition-colors",
    "rounded-[var(--radius-md)] hover:bg-row-wash",
    className,
  );
  if (!href) return <div className={shell}>{children}</div>;
  return (
    <Link
      href={href}
      className={cn(
        shell,
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
      )}
    >
      {children}
    </Link>
  );
}
