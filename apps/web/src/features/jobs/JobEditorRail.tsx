"use client";

import { useEffect, type ReactNode } from "react";
import type { Route } from "next";
import Link from "next/link";
import { Check, ListChecks } from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

import { activeSectionAt } from "./active-section";

export type EditorRailSection = { key: string; label: string };

/**
 * Stepper card for the job editor: numbered steps, the ones already passed
 * carry an olive check, the current one an ink number. It is a scrollspy, not
 * a gate: every section is always mounted and any step can be jumped to.
 */
export function JobEditorRail({
  sections,
  scrollRootRef,
  pinnedRef,
  active,
  onActiveChange,
  onSelect,
  secondaryActions,
  criteriaHref,
}: {
  sections: EditorRailSection[];
  scrollRootRef: React.RefObject<HTMLElement | null>;
  /** True while the current step was picked explicitly, not by scrolling. */
  pinnedRef: React.RefObject<boolean>;
  active: string;
  onActiveChange: (key: string) => void;
  onSelect: (key: string) => void;
  /** View job / Share job / status actions and the hiring progress card. They
   *  live here instead of the top bar, which has no room for them. */
  secondaryActions?: ReactNode;
  /** The job's scoring criteria; absent until the job has been saved once. */
  criteriaHref?: string;
}) {
  const t = useTranslations("jobs.form");
  useEffect(() => {
    const root = scrollRootRef.current;
    if (!root) return;
    let frame = 0;
    // A step picked with a button stays current until the person scrolls: near
    // the end of the column several steps share one scroll position.
    const release = () => {
      pinnedRef.current = false;
    };
    const update = () => {
      frame = 0;
      if (pinnedRef.current) return;
      const rootTop = root.getBoundingClientRect().top;
      const next = activeSectionAt({
        sections: sections.flatMap(({ key }) => {
          const el = document.getElementById(key);
          return el ? [{ key, top: el.getBoundingClientRect().top - rootTop }] : [];
        }),
        scrollTop: root.scrollTop,
        clientHeight: root.clientHeight,
        scrollHeight: root.scrollHeight,
      });
      if (next) onActiveChange(next);
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(update);
    };
    const releaseOn = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    root.addEventListener("scroll", onScroll, { passive: true });
    for (const type of releaseOn) window.addEventListener(type, release, { passive: true, capture: true });
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", onScroll);
      for (const type of releaseOn) window.removeEventListener(type, release, { capture: true });
    };
  }, [sections, scrollRootRef, pinnedRef, onActiveChange]);

  const activeIndex = Math.max(
    0,
    sections.findIndex((s) => s.key === active),
  );

  return (
    <>
      <aside className="hidden w-64 shrink-0 flex-col gap-3 overflow-y-auto p-4 md:flex">
        <nav
          aria-label={t("jobSections")}
          className="rounded-[var(--radius-card)] bg-card p-4 shadow-[var(--shadow-card)]"
        >
          <p className="mb-3 px-2 text-[15px] font-semibold tracking-[-0.01em] text-near-ink">
            {t("steps")}
          </p>
          <ol className="flex flex-col gap-0.5">
            {sections.map((s, index) => {
              const isActive = index === activeIndex;
              const isDone = index < activeIndex;
              return (
                <li key={s.key}>
                  <button
                    type="button"
                    onClick={() => onSelect(s.key)}
                    aria-current={isActive ? "step" : undefined}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-[var(--radius-inner)] px-2 py-2 text-left text-[13.5px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                      isActive
                        ? "bg-card-inset font-semibold text-near-ink"
                        : "text-soft-ink hover:bg-card-inset hover:text-near-ink",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold tabular-nums transition-colors",
                        isDone && "bg-success-olive text-pure-snow",
                        isActive && "bg-near-ink text-pure-snow",
                        !isDone && !isActive && "bg-soft-kraft text-soft-ink",
                      )}
                    >
                      {isDone ? <Check className="size-3.5" strokeWidth={3} /> : index + 1}
                    </span>
                    <span className="min-w-0 truncate">{s.label}</span>
                    {isDone ? <span className="sr-only">{t("visited")}</span> : null}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        {criteriaHref ? (
          <Link
            href={criteriaHref as Route}
            className="flex items-center gap-3 rounded-[var(--radius-card)] bg-card px-4 py-3 text-[13.5px] font-medium text-near-ink shadow-[var(--shadow-card)] hover:bg-card-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            <ListChecks className="size-4 shrink-0 text-soft-ink" aria-hidden />
            <span className="min-w-0 truncate">{t("criteria")}</span>
          </Link>
        ) : null}

        {secondaryActions ? (
          <div className="flex flex-col gap-1.5">{secondaryActions}</div>
        ) : null}
      </aside>
    </>
  );
}

/**
 * Phone/tablet step chips. Lives inside the editor's scroll column (not beside
 * it) so it sticks to the top of the form instead of becoming a flex sibling
 * that squeezes the form sideways.
 */
export function JobEditorMobileNav({
  sections,
  active,
  onSelect,
  criteriaHref,
}: {
  sections: EditorRailSection[];
  active: string;
  onSelect: (key: string) => void;
  criteriaHref?: string;
}) {
  const t = useTranslations("jobs.form");
  return (
    <nav
      aria-label={t("jobSections")}
      className="scrollbar-hide sticky top-0 z-10 flex shrink-0 gap-1.5 overflow-x-auto bg-background px-3 py-2 md:hidden"
    >
      {sections.map((s, index) => {
        const isActive = s.key === active;
        return (
          <button
            key={s.key}
            type="button"
            onClick={() => onSelect(s.key)}
            aria-current={isActive ? "step" : undefined}
            className={cn(
              "shrink-0 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
              isActive ? "bg-near-ink text-pure-snow" : "bg-soft-kraft text-soft-ink",
            )}
          >
            {index + 1}. {s.label}
          </button>
        );
      })}
      {criteriaHref ? (
        <Link
          href={criteriaHref as Route}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-hairline px-3.5 py-1.5 text-[13px] font-medium text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <ListChecks className="size-3.5" aria-hidden />
          {t("criteria")}
        </Link>
      ) : null}
    </nav>
  );
}
