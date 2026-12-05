import type { ComponentType, ReactNode } from "react"

import { cn } from "@/lib/utils"

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number }>

/**
 * The soft rounded tile that carries a card's or section's one icon
 * (DESIGN.md, Icons): white, hairline border, a whisper of depth, the icon in
 * ink. It names what the card is about; it is never repeated per row. Pass the
 * icon as `icon` (a component) or as children (a brand mark, a custom glyph).
 *
 * Sizes: `sm` 28 px for dense lists and sub-sections, `md` 32 px for card
 * headers (the default), `lg` 36 px for page-level rows such as the onboarding
 * card, `xl` 40 px for settings section headers and `2xl` 44 px for settings
 * page heroes. Tone `sage` is the soft green tile used for roles and policies.
 */
export function IconTile({
  icon: Icon,
  children,
  size = "md",
  tone = "snow",
  className,
}: {
  icon?: IconComponent
  children?: ReactNode
  size?: "sm" | "md" | "lg" | "xl" | "2xl"
  tone?: "snow" | "sage"
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="icon-tile"
      className={cn(
        "grid shrink-0 place-items-center",
        tone === "sage"
          ? "bg-sage-wash text-sage-ink ring-1 ring-sage-ink/10"
          : "border border-hairline bg-pure-snow text-near-ink shadow-[var(--shadow-soft)]",
        size === "sm" && "size-7 rounded-[var(--radius-sm)] [&_svg]:size-3.5",
        size === "md" && "size-8 rounded-[var(--radius-btn)] [&_svg]:size-4",
        size === "lg" && "size-9 rounded-[var(--radius-btn)] [&_svg]:size-[18px]",
        size === "xl" && "size-10 rounded-[var(--radius-btn)] [&_svg]:size-5",
        size === "2xl" && "size-11 rounded-2xl [&_svg]:size-6",
        className,
      )}
    >
      {Icon ? <Icon strokeWidth={1.8} /> : children}
    </span>
  )
}
