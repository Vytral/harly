"use client";

import { useTransition } from "react";
import type { Route } from "next";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Briefcase, ChevronDown } from "lucide-react";

import {
  withFocusParam,
  type ProfileApplicationOption,
} from "@/features/candidates/application-focus";
import { useApplicationStatusLabel, useStageLabel } from "@/features/pipeline/use-labels";
import { cn } from "@/lib/utils";

/**
 * Picks the application the whole profile acts on. The choice is the URL
 * (`?application=`): the server re-renders every part of the page for it, so
 * the decision bar, the tabs, the details card and a shared link can never
 * disagree. A native select is laid transparently over the pill so keyboard,
 * screen-reader and mobile pickers keep working; with one application it is a
 * static pill.
 */
export function ApplicationFocusSelector({
  applications,
  focusedApplicationId,
  className,
}: {
  applications: readonly ProfileApplicationOption[];
  focusedApplicationId: string | null;
  className?: string;
}) {
  const t = useTranslations("features.candidates.applicationFocus");
  const stageLabel = useStageLabel();
  const statusLabel = useApplicationStatusLabel();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  const focused =
    applications.find((application) => application.applicationId === focusedApplicationId) ??
    applications[0];
  if (!focused) return null;

  const pillClass =
    "inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-hairline bg-card px-3 text-[13px] font-medium text-near-ink";

  if (applications.length < 2) {
    return (
      <span className={cn(pillClass, className)} title={t("hint")}>
        <Briefcase className="size-3.5 shrink-0 text-soft-ink" strokeWidth={1.8} />
        <span className="truncate">{focused.jobTitle}</span>
      </span>
    );
  }

  function change(applicationId: string) {
    startTransition(() => {
      router.replace(
        `${pathname}${withFocusParam(window.location.search, applicationId)}` as Route,
        { scroll: false },
      );
    });
  }

  return (
    <label
      title={t("hint")}
      aria-busy={pending}
      className={cn(
        pillClass,
        "relative cursor-pointer transition-colors duration-150 hover:bg-card-inset focus-within:ring-[3px] focus-within:ring-ring/50",
        pending && "opacity-70",
        className,
      )}
    >
      <Briefcase className="size-3.5 shrink-0 text-soft-ink" strokeWidth={1.8} />
      <span className="truncate">{focused.jobTitle}</span>
      <ChevronDown className="size-3.5 shrink-0 text-soft-ink" strokeWidth={1.8} />
      <select
        aria-label={t("label")}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        value={focused.applicationId}
        onChange={(event) => change(event.target.value)}
      >
        {applications.map((application) => (
          <option key={application.applicationId} value={application.applicationId}>
            {t("option", {
              job: application.jobTitle,
              stage: application.currentStageName
                ? stageLabel(application.currentStageName)
                : statusLabel(application.status),
            })}
          </option>
        ))}
      </select>
    </label>
  );
}
