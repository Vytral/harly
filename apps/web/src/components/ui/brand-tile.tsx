import type { ComponentType, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A brand or file-type mark on a rounded tile with a little depth (a hairline
 * ring and a soft shadow), the way the original integrations page drew them.
 * Brand tiles keep their surface in dark mode on purpose: vendor marks are
 * drawn for a white (or, for the few light marks, a near-black) background
 * and disappear on a themed one. `surface="dark"` is for those light marks.
 * No gradients. Pass the mark as `logo` (a component) or as children.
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
  /** sm 32px, md 40px (lists), lg 48px, xl 56px (detail headers). */
  size?: "sm" | "md" | "lg" | "xl";
  surface?: "light" | "dark";
  logoClassName?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center shadow-[0_1px_2px_rgba(23,23,23,0.06),0_2px_6px_-1px_rgba(23,23,23,0.06)]",
        size === "xl"
          ? "size-14 rounded-2xl"
          : size === "lg"
            ? "size-12 rounded-xl"
            : size === "sm"
              ? "size-8 rounded-lg"
              : "size-10 rounded-xl",
        surface === "dark"
          ? "bg-[#18181b] text-white ring-1 ring-white/10"
          : "bg-white text-[#18181b] ring-1 ring-black/5 dark:ring-white/10",
        className,
      )}
    >
      {Logo ? (
        <Logo
          className={cn(
            size === "xl" ? "size-7" : size === "lg" ? "size-6" : size === "sm" ? "size-4" : "size-5",
            logoClassName,
          )}
        />
      ) : (
        children
      )}
    </span>
  );
}
