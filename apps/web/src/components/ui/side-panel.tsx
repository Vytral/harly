"use client"

import * as React from "react"
import { XIcon } from "lucide-react"
import { Drawer as DrawerPrimitive } from "vaul"
import { Slot } from "radix-ui"
import { useTranslations } from "next-intl"

import { UnsavedChangesDialog } from "@/components/focus-mode/UnsavedChangesDialog"
import { useUnsavedChangesGuard } from "@/components/focus-mode/useUnsavedChangesGuard"
import { Button } from "@/components/ui/button"
import { DirtyScope } from "@/components/ui/form-section"
import { useReturnFocus } from "@/components/ui/return-focus"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { cn } from "@/lib/utils"

type SidePanelProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
  className?: string
  /** 448 (default), 640 or 896 px. Ignored by the mobile bottom sheet. */
  size?: "md" | "lg" | "xl"
  /** Unsaved work: closing, following a link or leaving asks first. */
  dirty?: boolean
  /** Saving: the panel cannot be closed or submitted again. */
  busy?: boolean
  /** Wraps body and footer in a form; Cmd/Ctrl+Enter submits it. */
  onSubmit?: () => void
  initialFocusRef?: React.RefObject<HTMLElement | null>
  /** Beside the close button, such as previous and next record. */
  headerActions?: React.ReactNode
  /** Escape belongs to what has focus, such as a name being edited in place. */
  keepOnEscape?: (target: EventTarget | null) => boolean
}

const sizes = { md: "sm:max-w-md", lg: "sm:max-w-[640px]", xl: "sm:max-w-[896px]" } as const

const SidePanelCloseContext = React.createContext<(() => void) | null>(null)

/**
 * Wraps a Cancel button so it asks before discarding, like Escape does. Calling
 * `onOpenChange(false)` directly skips that question (right after a save).
 */
function SidePanelClose({ children }: { children: React.ReactElement<{ onClick?: React.MouseEventHandler }> }) {
  const close = React.useContext(SidePanelCloseContext)
  return (
    <Slot.Root
      onClick={(event: React.MouseEvent) => {
        if (!event.defaultPrevented) close?.()
      }}
    >
      {children}
    </Slot.Root>
  )
}

type Guard = {
  ask: () => Promise<boolean>
  /** Set while the question is inline, where Escape must answer it. */
  cancel?: () => void
}

type PanelProps = SidePanelProps & {
  requestClose: () => void
  guardRef: React.RefObject<Guard | null>
  contentProps: {
    onEscapeKeyDown: (event: KeyboardEvent) => void
    onPointerDownOutside: (event: Event) => void
    onOpenAutoFocus: (event: Event) => void
    onCloseAutoFocus: (event: Event) => void
  }
}

/**
 * Contextual work surface: right-side panel on desktop and a Vaul bottom sheet
 * on mobile. Use a full page for multi-section or editor-heavy workflows.
 */
function SidePanel(props: SidePanelProps) {
  const isMobile = useMediaQuery("(max-width: 767px)")
  const focus = useReturnFocus()
  const guard = React.useRef<Guard | null>(null)
  const { onOpenChange, busy, initialFocusRef, keepOnEscape } = props
  // What the panel holds says so itself (`useDirtyValues`, `useRegisterDirty`).
  const [childDirty, setChildDirty] = React.useState(false)
  const dirty = props.dirty === undefined && !childDirty ? undefined : Boolean(props.dirty) || childDirty

  const requestClose = React.useCallback(() => {
    if (busy) return
    if (!guard.current) return onOpenChange(false)
    void guard.current.ask().then((leave) => {
      if (leave) onOpenChange(false)
    })
  }, [busy, onOpenChange])

  const intercept = (event: Event) => {
    event.preventDefault()
    requestClose()
  }
  const interceptOutside = (event: Event) => {
    const source = (event as CustomEvent<{ originalEvent?: PointerEvent }>).detail?.originalEvent
    // Right clicks outside never dismiss a modal.
    if (source && (source.button !== 0 || source.ctrlKey)) return event.preventDefault()
    intercept(event)
  }
  const panel: PanelProps = {
    ...props,
    dirty,
    children: <DirtyScope onDirtyChange={setChildDirty}>{props.children}</DirtyScope>,
    onOpenChange: (next) => (next ? onOpenChange(true) : requestClose()),
    requestClose,
    guardRef: guard,
    contentProps: {
      onEscapeKeyDown: (event) => {
        if (keepOnEscape?.(event.target)) return event.preventDefault()
        if (!guard.current?.cancel) return intercept(event)
        event.preventDefault()
        guard.current.cancel()
      },
      onPointerDownOutside: interceptOutside,
      onOpenAutoFocus: (event) => {
        focus.remember()
        const target = initialFocusRef?.current
        // Vaul does not move focus by itself; without it the sheet opens with focus behind it.
        const fallback = isMobile ? (event.target as HTMLElement | null) : null
        if (!target && !fallback) return
        event.preventDefault()
        ;(target ?? fallback)?.focus()
      },
      onCloseAutoFocus: focus.restore,
    },
  }

  return (
    <SidePanelCloseContext.Provider value={requestClose}>
      {isMobile ? <MobileSidePanel {...panel} /> : <DesktopSidePanel {...panel} />}
    </SidePanelCloseContext.Provider>
  )
}

/** Mounted only for panels that declare `dirty`, so others need no router. */
function DirtyGuard({
  dirty,
  guardRef,
  inline = false,
  onAsking,
}: {
  dirty: boolean
  guardRef: React.RefObject<Guard | null>
  inline?: boolean
  onAsking?: (asking: boolean) => void
}) {
  const { confirmDiscard, discardDialogProps } = useUnsavedChangesGuard(dirty)
  const { open, onCancel, onConfirm } = discardDialogProps
  React.useEffect(() => {
    guardRef.current = { ask: confirmDiscard, cancel: inline && open ? onCancel : undefined }
    return () => {
      guardRef.current = null
    }
  }, [confirmDiscard, guardRef, inline, open, onCancel])
  React.useEffect(() => {
    onAsking?.(open)
  }, [onAsking, open])

  if (!inline) return <UnsavedChangesDialog {...discardDialogProps} />
  return open ? <InlineDiscard onCancel={onCancel} onConfirm={onConfirm} /> : null
}

/**
 * The same question drawn inside the bottom sheet. Vaul ships its own copy of
 * Radix, so a dialog stacked over it fights the sheet for focus and Escape.
 */
function InlineDiscard({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const t = useTranslations("ui.unsavedChangesDialog")
  const id = React.useId()
  const keep = React.useRef<HTMLButtonElement>(null)
  const leave = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    const before = document.activeElement
    keep.current?.focus()
    return () => {
      // After the sheet's content is interactive again.
      setTimeout(() => {
        if (before instanceof HTMLElement && before.isConnected) before.focus()
      })
    }
  }, [])

  return (
    <div className="absolute inset-0 z-10 flex items-end rounded-t-xl bg-ink/30 p-3">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        className="flex w-full flex-col gap-3 rounded-[var(--radius-card)] bg-pure-snow p-5 text-near-ink shadow-[var(--shadow-float)]"
        onKeyDown={(event) => {
          if (event.key !== "Tab") return
          event.preventDefault()
          event.stopPropagation()
          ;(document.activeElement === keep.current ? leave : keep).current?.focus()
        }}
      >
        <p id={`${id}-title`} className="text-[18px] leading-snug font-semibold">{t("title")}</p>
        <p id={`${id}-description`} className="text-sm leading-6 text-soft-ink">{t("description")}</p>
        <Button ref={keep} type="button" variant="soft" onClick={onCancel}>{t("cancelLabel")}</Button>
        <Button ref={leave} type="button" onClick={onConfirm}>{t("confirmLabel")}</Button>
      </div>
    </div>
  )
}

function DesktopSidePanel({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  className,
  size = "md",
  headerActions,
  contentProps,
  requestClose,
  guardRef,
  ...body
}: PanelProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {trigger ? <SheetTrigger asChild>{trigger}</SheetTrigger> : null}
      <SheetContent
        side="right"
        showCloseButton={false}
        className={cn("flex w-full flex-col gap-0 p-0", sizes[size], className)}
        {...contentProps}
        {...(description ? null : { "aria-describedby": undefined })}
      >
        <PanelHeader
          title={<SheetTitle>{title}</SheetTitle>}
          description={description ? <SheetDescription>{description}</SheetDescription> : undefined}
          actions={headerActions}
          close={<CloseButton onClick={requestClose} />}
        />
        <PanelBody {...body} />
        {body.dirty !== undefined ? <DirtyGuard dirty={body.dirty} guardRef={guardRef} /> : null}
      </SheetContent>
    </Sheet>
  )
}

function MobileSidePanel({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  className,
  headerActions,
  contentProps,
  requestClose,
  guardRef,
  dirty,
  busy,
  ...body
}: PanelProps) {
  const [asking, setAsking] = React.useState(false)
  return (
    <DrawerPrimitive.Root
      open={open}
      onOpenChange={onOpenChange}
      direction="bottom"
      handleOnly
      fixed
      // A drag cannot ask first, so it only snaps back while there is work to lose.
      dismissible={!dirty && !busy}
    >
      {trigger ? <DrawerPrimitive.Trigger asChild>{trigger}</DrawerPrimitive.Trigger> : null}
      <DrawerPrimitive.Portal>
        <DrawerPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <DrawerPrimitive.Content
          className={cn(
            "fixed inset-x-0 bottom-0 z-50 flex max-h-[calc(100dvh-0.75rem)] flex-col rounded-t-xl border bg-background shadow-lg outline-none",
            className,
          )}
          {...contentProps}
          {...(description ? null : { "aria-describedby": undefined })}
        >
          <div className="flex min-h-0 flex-1 flex-col" inert={asking}>
            <DrawerPrimitive.Handle className="mx-auto mt-3 h-1.5 w-10 rounded-full bg-muted-foreground/30" />
            <PanelHeader
              title={<DrawerPrimitive.Title>{title}</DrawerPrimitive.Title>}
              description={description ? <DrawerPrimitive.Description>{description}</DrawerPrimitive.Description> : undefined}
              actions={headerActions}
              close={<CloseButton onClick={requestClose} />}
            />
            <PanelBody {...body} busy={busy} />
          </div>
          {dirty !== undefined ? (
            <DirtyGuard dirty={dirty} guardRef={guardRef} inline onAsking={setAsking} />
          ) : null}
        </DrawerPrimitive.Content>
      </DrawerPrimitive.Portal>
    </DrawerPrimitive.Root>
  )
}

function PanelBody({
  children,
  footer,
  onSubmit,
  busy,
}: Pick<SidePanelProps, "children" | "footer" | "onSubmit" | "busy">) {
  const content = (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
      {footer ? <PanelFooter>{footer}</PanelFooter> : null}
    </>
  )
  if (!onSubmit) return content
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        // Portals bubble through React, not the DOM: keep it from a parent form.
        event.stopPropagation()
        if (!busy) onSubmit()
      }}
      onKeyDownCapture={(event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return
        if (event.nativeEvent.isComposing || event.repeat) return
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.requestSubmit()
      }}
    >
      {content}
    </form>
  )
}

function PanelHeader({
  title,
  description,
  actions,
  close,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  close: React.ReactNode
}) {
  return (
    <div className={"relative flex shrink-0 items-start gap-2 border-b px-5 py-4 pr-12"}>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-left break-words">
        <div className="font-semibold text-foreground">{title}</div>
        {description ? <div className="text-sm text-muted-foreground">{description}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      <div className="absolute top-3.5 right-3.5">{close}</div>
    </div>
  )
}

function PanelFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-auto flex shrink-0 flex-row justify-end gap-2 border-t px-5 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
      {children}
    </div>
  )
}

function CloseButton(props: React.ComponentProps<typeof Button>) {
  const t = useTranslations("ui.sidePanel")
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-8"
      aria-label={t("closePanel")}
      {...props}
    >
      <XIcon className="size-4" />
    </Button>
  )
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = React.useState(false)

  React.useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)

    update()
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [query])

  return matches
}

export { SidePanel, SidePanelClose }
