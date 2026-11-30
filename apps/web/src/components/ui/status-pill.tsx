import type { ComponentType } from "react";

import { TONE_CHIP_CLASS, type StatusTone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

/**
 * The one status chip (DESIGN.md, "Status colour"). Meaning is carried by the
 * text first and the tone second; the dot keeps it readable without colour.
 * Ask `lib/status-tone.ts` for the tone, never pick one by hand for an entity
 * status.
 */
export type StatusPillTone = StatusTone;

export type StatusPillSize = "sm" | "md";

const sizeClasses: Record<StatusPillSize, string> = {
  sm: "px-2 py-0.5 text-micro",
  md: "px-2.5 py-1 text-caption leading-none",
};

export function StatusPill({
  tone = "neutral",
  size = "md",
  dot = true,
  icon: Icon,
  children,
  className,
}: {
  tone?: StatusPillTone;
  size?: StatusPillSize;
  /** Leading 6px dot in the current text colour. Decorative. */
  dot?: boolean;
  /** A leading icon in place of the dot. Decorative: the text carries the meaning. */
  icon?: ComponentType<{ className?: string }>;
  children: React.ReactNode;
  /** Layout only (margins, shrink). Colours come from the tone. */
  className?: string;
}) {
  return (
    <span
      data-slot="status-pill"
      data-tone={tone}
      className={cn(
        "font-chrome inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors duration-150",
        sizeClasses[size],
        TONE_CHIP_CLASS[tone],
        className,
      )}
    >
      {dot && !Icon ? (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      ) : null}
      {Icon ? <Icon aria-hidden="true" className="size-3" /> : null}
      {children}
    </span>
  );
}
