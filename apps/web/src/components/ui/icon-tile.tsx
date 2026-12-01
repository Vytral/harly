import type { ComponentType, ReactNode } from "react"

import { cn } from "@/lib/utils"

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number }>

/**
 * The soft rounded tile that carries a card's or section's one icon
 * (DESIGN.md, Icons): white, hairline border, a whisper of depth, the icon in
 * ink. It names what the card is about; it is never repeated per row. Pass the
 * icon as `icon` (a component) or as children (a brand mark, a custom glyph).
 *
 * Sizes: `sm` 28 px for dense lists and sub-sections, `md` 32 px for card and
 * section headers (the default), `lg` 36 px for page-level rows such as the
 * onboarding card.
 */
export function IconTile({
  icon: Icon,
  children,
  size = "md",
  className,
}: {
  icon?: IconComponent
  children?: ReactNode
  size?: "sm" | "md" | "lg"
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="icon-tile"
      className={cn(
        "grid shrink-0 place-items-center border border-hairline bg-pure-snow text-near-ink shadow-[var(--shadow-soft)]",
        size === "sm" && "size-7 rounded-[var(--radius-sm)] [&_svg]:size-3.5",
        size === "md" && "size-8 rounded-[var(--radius-btn)] [&_svg]:size-4",
        size === "lg" && "size-9 rounded-[var(--radius-btn)] [&_svg]:size-[18px]",
        className,
      )}
    >
      {Icon ? <Icon strokeWidth={1.8} /> : children}
    </span>
  )
}
