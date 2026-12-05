"use client";

import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { UserAvatar } from "@/components/ui/UserAvatar";
import { stageLabel } from "@/features/pipeline/stage-label";
import { cn } from "@/lib/utils";

/**
 * The "Job · Stage" line under the subject's name. Empty parts are dropped, so
 * a candidate without an application shows nothing and one with a job but no
 * stage shows only the job. Pure for tests.
 */
export function subjectContextLine(
  jobTitle?: string | null,
  stageName?: string | null,
): string | null {
  const parts = [jobTitle, stageName]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Who a candidate- or application-scoped Dialog or Sheet is about: avatar,
 * name and "Job · Stage". Sits at the top of the overlay body, under the
 * title. The stage is plain text, never a coloured chip.
 */
export function SubjectRow({
  name,
  avatarUrl,
  jobTitle,
  stageName,
  href,
  className,
}: {
  name: string;
  avatarUrl?: string | null;
  jobTitle?: string | null;
  /** Stored stage name; default stage names are shown in the viewer's language. */
  stageName?: string | null;
  /** Links the name to the candidate, e.g. the profile page. */
  href?: Route;
  className?: string;
}) {
  const tStages = useTranslations("labels.pipeline.stages");
  const context = subjectContextLine(
    jobTitle,
    stageName?.trim() ? stageLabel(stageName, tStages) : null,
  );
  const nameClasses = "truncate text-body font-medium text-near-ink";

  return (
    <div data-slot="subject-row" className={cn("flex min-w-0 items-center gap-3", className)}>
      <UserAvatar name={name} src={avatarUrl} className="size-10 shrink-0" />
      <div className="flex min-w-0 flex-col">
        {href ? (
          <Link
            href={href}
            className={cn(
              nameClasses,
              "rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50",
            )}
          >
            {name}
          </Link>
        ) : (
          <span className={nameClasses}>{name}</span>
        )}
        {context ? <span className="truncate text-small text-soft-ink">{context}</span> : null}
      </div>
    </div>
  );
}
