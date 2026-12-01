import { fieldControlClassName } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * One field language for every sign-in screen (staff and candidate): label
 * above, boxed 40 px input, near-ink primary button. Built on the shared
 * `Input` chrome so auth screens match the forms inside the product.
 */
export const authLabelClassName = "block text-small font-medium text-near-ink";

/** `auth-field` keeps browser autofill from painting the field yellow. */
export const authInputClassName = cn(fieldControlClassName, "auth-field h-10");

/** Show/hide password toggle placed inside a `relative` wrapper around the input. */
export const authEyeButtonClassName =
  "absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-[var(--radius-btn)] text-soft-ink transition-colors hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink";

export const authPrimaryButtonClassName =
  "flex h-10 w-full items-center justify-center gap-2 rounded-[var(--radius-btn)] bg-near-ink text-body font-medium text-pure-snow transition-colors hover:bg-[var(--near-ink-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-card-inset disabled:text-quiet-mist";

export const authSecondaryButtonClassName =
  "flex h-10 w-full items-center justify-center gap-2 rounded-[var(--radius-btn)] border border-mist-border bg-pure-snow text-body font-medium text-near-ink transition-colors hover:bg-card-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink disabled:cursor-not-allowed disabled:opacity-50";
