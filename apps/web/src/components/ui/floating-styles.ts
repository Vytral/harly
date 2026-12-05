/**
 * One look and one motion for every floating surface (DropdownMenu, Select,
 * Popover, combobox lists, sub-menus): DESIGN.md, Overlays.
 *
 * Surface: white on a hairline, 10 px corners, the float shadow (stronger in
 * dark mode, see globals.css).
 *
 * Motion: opening scales up from 97 % and fades in over 150 ms with a 4 px
 * drift away from the trigger; closing is quicker (100 ms) and only fades and
 * scales down, so dismissing never feels sluggish. Both come from
 * tw-animate-css (imported in globals.css); Radix keeps the content mounted
 * until the exit animation ends. Under prefers-reduced-motion the global guard
 * in globals.css cuts every animation to 1 ms, so menus appear and disappear
 * at once.
 */
export const floatingSurface =
  "rounded-[var(--radius-inner)] border border-hairline bg-popover text-popover-foreground shadow-[var(--shadow-float)]"

export const floatingMotion =
  "ease-out data-[state=open]:animate-in data-[state=open]:duration-150 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97] data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 data-[state=closed]:animate-out data-[state=closed]:duration-100 data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.97]"

/** A row in a menu or list: 36 px, 8 px corners, a soft wash when highlighted. */
export const floatingItem =
  "relative flex min-h-9 cursor-default items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-body text-near-ink outline-hidden select-none transition-colors duration-100 focus:bg-row-wash data-[highlighted]:bg-row-wash data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-soft-ink"

/** A group label inside a menu: small, quiet, never a click target. */
export const floatingLabel = "px-2.5 pt-2 pb-1 text-caption font-medium text-faint-ink"

/** A divider between groups, edge to edge inside the 6 px padding. */
export const floatingSeparator = "-mx-1.5 my-1.5 h-px bg-hairline"
