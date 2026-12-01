import type { ComponentType, ReactNode, SVGProps } from "react"

import { cn } from "@/lib/utils"

/**
 * Spot illustrations (DESIGN.md: at most one per page): a soft lime-wash blob
 * with an ink glyph and two lime accents. `SpotSuccess` marks a finished
 * moment; `SpotIcon` carries an empty state's icon, Harly's warm "nothing here
 * yet". They only use
 * theme tokens (lime-wash, near-ink, chartreuse-signal, card), so dark mode
 * follows without any per-theme assets. Decorative: aria-hidden by default.
 */
type SpotProps = Omit<SVGProps<SVGSVGElement>, "children"> & { size?: number }

const BLOB =
  "M48 7C64 6 84 15 88 33c4 17-4 25-3 38-1 12-16 20-35 19C32 90 12 82 8 64 5 49 14 42 15 30 17 17 32 8 48 7Z"

function Spot({
  size = 96,
  className,
  children,
  ...props
}: SpotProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 96 96"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cn("shrink-0 text-near-ink", className)}
      {...props}
    >
      <path d={BLOB} fill="var(--lime-wash)" />
      <circle cx="82" cy="18" r="3" fill="var(--chartreuse-signal)" />
      <circle cx="12" cy="76" r="2" fill="var(--chartreuse-signal)" />
      <g
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </g>
    </svg>
  )
}

export function SpotSuccess(props: SpotProps) {
  return (
    <Spot {...props}>
      <circle cx="48" cy="48" r="20" fill="var(--chartreuse-signal)" />
      <path d="m39 49 7 7 13-15" />
    </Spot>
  )
}

/** An empty state's icon on the lime-wash blob (used by `EmptyState`). */
export function SpotIcon({
  icon: Icon,
  size = 72,
  className,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  size?: number
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size }}
      className={cn("relative inline-flex shrink-0 items-center justify-center text-near-ink", className)}
    >
      <svg viewBox="0 0 96 96" className="absolute inset-0 size-full" fill="none" focusable="false">
        <path d={BLOB} fill="var(--lime-wash)" />
        <circle cx="82" cy="18" r="3" fill="var(--chartreuse-signal)" />
        <circle cx="12" cy="76" r="2" fill="var(--chartreuse-signal)" />
      </svg>
      <Icon className="relative size-[30%]" strokeWidth={1.8} />
    </span>
  )
}
