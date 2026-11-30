import type { ComponentType, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A brand or file-type mark on a plain tile (DESIGN.md, Icons): white with a
 * hairline ring, no gradients. `surface="dark"` is for the few marks that are
 * drawn light and disappear on white. Pass the mark as `logo` (a component) or
 * as children.
 */
export function BrandTile({
  logo: Logo,
  children,
  size = "md",
  surface = "light",
  logoClassName,
  className,
}: {
  logo?: ComponentType<{ className?: string }>;
  children?: ReactNode;
  size?: "sm" | "md" | "lg";
  surface?: "light" | "dark";
  logoClassName?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-[var(--radius-md)] ring-1 ring-hairline",
        size === "lg" ? "size-12" : size === "sm" ? "size-8 rounded-[var(--radius-sm)]" : "size-10",
        surface === "dark" ? "bg-near-ink text-pure-snow" : "bg-pure-snow text-near-ink",
        className,
      )}
    >
      {Logo ? <Logo className={cn(size === "lg" ? "size-6" : size === "sm" ? "size-4" : "size-5", logoClassName)} /> : children}
    </span>
  );
}
