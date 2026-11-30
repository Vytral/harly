"use client"

import * as React from "react"
import Link from "next/link"
import type { Route } from "next"
import { Tabs as TabsPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/**
 * Tabs switch between views of the same object or page (DESIGN.md,
 * Components). One look everywhere: an underline row, 14/500 labels, an
 * optional quiet count. To change the presentation of the same data (List /
 * Board, chart metric) use `SegmentedControl`; filters are never tabs.
 *
 * Three entry points share the recipe:
 * - `Tabs` / `TabsList` / `TabsTrigger` / `TabsContent`: Radix tabs with panels.
 * - `TabBar`: a controlled button tablist without panels (popover filters).
 * - `LinkTabs`: route-driven tabs where each tab is a link (`?view=trash`).
 */

const tabListClass = "flex w-full min-w-0 items-center gap-5 overflow-x-auto border-b border-hairline scrollbar-hide"

const tabTriggerClass = cn(
  "relative -mb-px inline-flex h-9 shrink-0 items-center gap-1.5 border-b-2 border-transparent text-body font-medium whitespace-nowrap text-soft-ink transition-colors duration-150",
  "hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink focus-visible:ring-offset-2",
  "disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
)

const tabActiveClass = "border-near-ink text-near-ink"

function TabCount({ count }: { count: number | undefined }) {
  if (count === undefined) return null
  return <span className="text-small font-normal tabular-nums text-faint-ink">{count}</span>
}

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn("flex flex-col gap-4", className)}
      {...props}
    />
  )
}

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List data-slot="tabs-list" className={cn(tabListClass, className)} {...props} />
}

function TabsTrigger({
  className,
  count,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> & {
  /** Optional quiet count after the label. */
  count?: number
}) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(tabTriggerClass, "data-[state=active]:border-near-ink data-[state=active]:text-near-ink", className)}
      {...props}
    >
      {children}
      <TabCount count={count} />
    </TabsPrimitive.Trigger>
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content data-slot="tabs-content" className={cn("flex-1 outline-none", className)} {...props} />
}

export type TabItem<T extends string> = {
  value: T
  label: React.ReactNode
  count?: number
}

/** Controlled button tablist with no panels (the content below re-filters). */
function TabBar<T extends string>({
  items,
  value,
  onValueChange,
  "aria-label": ariaLabel,
  className,
}: {
  items: ReadonlyArray<TabItem<T>>
  value: T
  onValueChange: (value: T) => void
  "aria-label": string
  className?: string
}) {
  return (
    <div role="tablist" aria-label={ariaLabel} className={cn(tabListClass, className)}>
      {items.map((item) => {
        const active = item.value === value
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onValueChange(item.value)}
            className={cn(tabTriggerClass, active && tabActiveClass)}
          >
            {item.label}
            <TabCount count={item.count} />
          </button>
        )
      })}
    </div>
  )
}

/** Route-driven tabs: each tab is a link; the page decides which one is active. */
function LinkTabs({
  items,
  "aria-label": ariaLabel,
  className,
}: {
  items: ReadonlyArray<{ href: Route; label: React.ReactNode; count?: number; active: boolean }>
  "aria-label": string
  className?: string
}) {
  return (
    <nav aria-label={ariaLabel} className={cn(tabListClass, className)}>
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={item.active ? "page" : undefined}
          className={cn(tabTriggerClass, item.active && tabActiveClass)}
        >
          {item.label}
          <TabCount count={item.count} />
        </Link>
      ))}
    </nav>
  )
}

/**
 * The recipe as classes, for tab rows that need a control the components do
 * not cover (for example a "More" popover at the end of the row).
 */
const tabClasses = { list: tabListClass, trigger: tabTriggerClass, active: tabActiveClass } as const

export { Tabs, TabsList, TabsTrigger, TabsContent, TabBar, LinkTabs, tabClasses }
