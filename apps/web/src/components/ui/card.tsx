import * as React from "react"

import { cn } from "@/lib/utils"

function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn(
        "flex flex-col gap-5 rounded-[var(--radius-card)] bg-card py-5 text-card-foreground shadow-[var(--shadow-card)]",
        className
      )}
      {...props}
    />
  )
}

/**
 * Card header. Pass `title` (and optionally `count` and `action`) for the
 * standard section header (DESIGN.md, Shape and depth): 15/600 title, a quiet
 * count, a right-aligned soft action, and never an icon. Compose with
 * `CardTitle` / `CardDescription` / `CardAction` children for anything else.
 */
function CardHeader({
  className,
  title,
  count,
  action,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  title?: React.ReactNode
  /** Quiet count after the title; hidden when zero or absent. */
  count?: number
  action?: React.ReactNode
}) {
  if (title !== undefined) {
    return (
      <div
        data-slot="card-header"
        className={cn("flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5", className)}
        {...props}
      >
        <h2 className="flex min-w-0 items-baseline gap-2 text-title font-semibold text-near-ink">
          <span className="min-w-0 truncate">{title}</span>
          {typeof count === "number" && count > 0 ? (
            <span className="text-small font-normal tabular-nums text-faint-ink">{count}</span>
          ) : null}
        </h2>
        {action}
        {children}
      </div>
    )
  }
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-5 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-5",
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn("text-title font-semibold", className)}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-5", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center px-5 [.border-t]:pt-5", className)}
      {...props}
    />
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
