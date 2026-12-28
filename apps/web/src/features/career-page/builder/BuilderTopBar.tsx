"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { FocusModeTopBar } from "@/components/focus-mode/FocusModeTopBar";
import { cn } from "@/lib/utils";

import { ArrowLeftIcon, ExternalLinkIcon, EyeIcon, LoaderIcon, TrashIcon } from "./builder-icons";

/** What the recruiter has relative to the public page. */
export type PublishState =
  | "never" // never published: the live page is the default board
  | "dirty" // edits not saved yet
  | "draft" // saved, not live
  | "saving"
  | "publishing"
  | "live";

const STATUS_DOT: Record<PublishState, string> = {
  never: "bg-warning-clay",
  dirty: "bg-warning-clay",
  draft: "bg-warning-clay",
  saving: "bg-quiet-mist animate-pulse motion-reduce:animate-none",
  publishing: "bg-quiet-mist animate-pulse motion-reduce:animate-none",
  live: "bg-success-olive",
};

/** Unavailable actions stay focusable, so saving does not drop keyboard focus. */
const UNAVAILABLE = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

export function BuilderTopBar({
  state,
  flash,
  templateLabel,
  canSave,
  canPublish,
  canDiscard,
  canPreview,
  onExit,
  onSave,
  onPublish,
  onDiscard,
  onPreview,
  onTemplateClick,
  boardUrl,
}: {
  state: PublishState;
  /** A result that has just happened, shown in place of the state for a moment. */
  flash: "saved" | "published" | null;
  templateLabel: string;
  canSave: boolean;
  canPublish: boolean;
  canDiscard: boolean;
  canPreview: boolean;
  onExit: () => void;
  onSave: () => void;
  onPublish: () => void;
  onDiscard: () => void;
  onPreview: () => void;
  onTemplateClick: () => void;
  boardUrl: string;
}) {
  const t = useTranslations("features.careerPage.builderTopBar");
  // Server snapshot is false so the shortcut hint never causes a hydration mismatch.
  const isMac = useSyncExternalStore(
    () => () => {},
    () => /Mac|iPhone|iPad/.test(navigator.platform),
    () => false,
  );

  const statusText =
    flash === "published" && state === "live"
      ? t("publishedJustNow")
      : flash === "saved" && state !== "dirty"
        ? t("savedJustNow")
        : t(`status.${state}`);
  const status = (
    <>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[state])} />
      {statusText}
    </>
  );

  return (
    <>
      {/* One announcer: the visible status is drawn in one of two places. */}
      <span role="status" aria-live="polite" className="sr-only">
        {statusText}
      </span>
      <FocusModeTopBar
        className="border-hairline bg-pure-snow/80 supports-[backdrop-filter]:bg-pure-snow/70"
        left={
          <div className="flex min-w-0 items-center gap-3">
            <Button variant="ghost" size="sm" onClick={onExit} aria-label={t("exit")} className="text-soft-ink hover:text-near-ink">
              <ArrowLeftIcon className="size-4" />
              <span className="hidden sm:inline">{t("exit")}</span>
            </Button>
            <span aria-hidden className="hidden h-5 w-px bg-hairline lg:block" />
            <div className="hidden min-w-0 items-center gap-2 lg:flex">
              <span className="truncate text-[14px] font-semibold text-near-ink">{t("title")}</span>
              <button
                type="button"
                onClick={onTemplateClick}
                className="rounded-full bg-card-inset px-2 py-0.5 text-[12px] font-medium text-soft-ink transition-colors hover:bg-soft-kraft hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {templateLabel}
              </button>
            </div>
          </div>
        }
        right={
          <>
            <span aria-hidden className="hidden items-center gap-2 whitespace-nowrap text-[13px] font-medium text-soft-ink lg:inline-flex">
              {status}
            </span>
            <Button variant="ghost" size="sm" asChild className="text-soft-ink hover:text-near-ink">
              <a href={boardUrl} target="_blank" rel="noopener noreferrer" aria-label={t("viewLive")} title={t("viewLive")}>
                <ExternalLinkIcon className="size-4" />
                <span className="hidden xl:inline">{t("viewLive")}</span>
              </a>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={onPreview}
              aria-disabled={!canPreview}
              aria-label={t("preview")}
              title={t("previewTitle")}
              className={cn("text-soft-ink hover:text-near-ink", UNAVAILABLE)}
            >
              <EyeIcon className="size-4" />
              <span className="hidden xl:inline">{t("preview")}</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={onDiscard}
              aria-disabled={!canDiscard}
              aria-label={t("discard")}
              title={t("discard")}
              className={cn("text-soft-ink hover:text-near-ink", UNAVAILABLE)}
            >
              <TrashIcon className="size-4" />
              <span className="hidden xl:inline">{t("discard")}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={onSave}
              aria-disabled={!canSave}
              aria-label={t("saveDraft")}
              aria-keyshortcuts={isMac ? "Meta+S" : "Control+S"}
              title={t("saveShortcutTitle", { shortcut: isMac ? "⌘S" : "Ctrl+S" })}
              className={UNAVAILABLE}
            >
              {state === "saving" ? <LoaderIcon className="size-4 animate-spin" /> : null}
              <span className="hidden sm:inline">{state === "saving" ? t("savingDraft") : t("saveDraft")}</span>
              <span className="sm:hidden">{t("saveShort")}</span>
            </Button>
            <Button size="sm" onClick={onPublish} aria-disabled={!canPublish} className={UNAVAILABLE}>
              {state === "publishing" ? <LoaderIcon className="size-4 animate-spin" /> : null}
              {state === "publishing" ? t("publishing") : t("publish")}
            </Button>
          </>
        }
      />
      <div aria-hidden className="flex items-center justify-center gap-2 border-b border-hairline bg-pure-snow px-4 py-1 text-[12px] font-medium text-soft-ink lg:hidden">
        {status}
      </div>
    </>
  );
}
