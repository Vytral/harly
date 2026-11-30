import type { ComponentType } from "react";

import { cn } from "@/lib/utils";

/**
 * A brand or file-type mark on a plain tile (DESIGN.md, Icons): white with a
 * hairline ring, no gradients. `surface="dark"` is for the few marks that are
 * drawn light and disappear on white.
 */
export function BrandTile({
  logo: Logo,
  size = "md",
  surface = "light",
  logoClassName,
  className,
}: {
  logo: ComponentType<{ className?: string }>;
  size?: "md" | "lg";
  surface?: "light" | "dark";
  logoClassName?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-[var(--radius-md)] ring-1 ring-hairline",
        size === "lg" ? "size-12" : "size-10",
        surface === "dark" ? "bg-near-ink text-pure-snow" : "bg-pure-snow text-near-ink",
        className,
      )}
    >
      <Logo className={cn(size === "lg" ? "size-6" : "size-5", logoClassName)} />
    </span>
  );
}
