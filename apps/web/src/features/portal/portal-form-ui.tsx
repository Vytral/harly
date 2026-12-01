"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";

import { fieldControlClassName } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Same field chrome as the dashboard and the sign-in screens (`Input`). */
export const portalInputClass = cn(fieldControlClassName, "h-10");

export const portalPrimaryButtonClass = cn(
  "inline-flex h-10 w-full items-center justify-center gap-2 rounded-[var(--radius-btn)] bg-near-ink px-4 text-body font-medium text-pure-snow",
  "transition-colors duration-150 hover:bg-[var(--near-ink-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink focus-visible:ring-offset-2",
  "disabled:cursor-not-allowed disabled:bg-card-inset disabled:text-quiet-mist",
);

export const portalSecondaryButtonClass = cn(
  "flex h-10 w-full items-center justify-center gap-2 rounded-[var(--radius-btn)] border border-mist-border bg-pure-snow px-4 text-body font-medium text-near-ink",
  "transition-colors duration-150 hover:bg-card-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink disabled:cursor-not-allowed disabled:opacity-50",
);

export const portalLinkButtonClass =
  "text-sm text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline";

export function PortalField({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: (props: {
    id: string;
    "aria-describedby": string | undefined;
    "aria-invalid": boolean;
  }) => React.ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-small font-medium text-near-ink">
        {label}
      </label>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": Boolean(error) })}
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function PortalFormError({ message }: { message: string | null }) {
  // Always mounted so screen readers announce changes to the live region.
  return (
    <div role="alert" aria-live="assertive">
      {message ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm text-destructive">
          {message}
        </p>
      ) : null}
    </div>
  );
}

/** One-time recovery codes: shown once, with copy/download, then acknowledged. */
export function RecoveryCodesPanel({
  codes,
  onDone,
  doneLabel,
}: {
  codes: string[];
  onDone: () => void;
  doneLabel?: string;
}) {
  const t = useTranslations("features.portal.portalFormUi");
  const text = codes.join("\n");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* the codes stay selectable on screen */
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([text + "\n"], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "portal-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-foreground">{t("saveRecoveryCodes")}</h3>
        <p className="mt-1.5 text-sm text-muted-foreground">{t("recoveryCodesBody")}</p>
      </div>
      <ul
        aria-label={t("recoveryCodesList")}
        className="grid grid-cols-1 gap-1.5 rounded-xl border bg-muted/40 p-3 font-mono text-sm sm:grid-cols-2"
      >
        {codes.map((c) => (
          <li key={c} className="select-all">
            {c}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <button type="button" onClick={copy} className={portalSecondaryButtonClass}>
          {t("copy")}
        </button>
        <button type="button" onClick={download} className={portalSecondaryButtonClass}>
          {t("download")}
        </button>
      </div>
      <button type="button" onClick={onDone} className={portalPrimaryButtonClass}>
        {doneLabel ?? t("savedCodes")}
      </button>
    </div>
  );
}
