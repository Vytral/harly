import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { Route } from "next";
import { CalendarDays, FileSignature, Upload, Coffee } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CandidateExpectation } from "./expectations-data";
import { PortalExpectation } from "./PortalExpectation";
import { PortalInterviewItem } from "./PortalInterviewItem";
import type { PortalTask } from "./tasks";

export type PortalNextStepData =
  | PortalTask
  | {
      kind: "waiting";
      headline: string;
      body: string;
      expectation?: (CandidateExpectation & { now: Date }) | null;
    };

function taskTitle(t: ReturnType<typeof useTranslations<"portal.nextStep">>, task: PortalTask): string {
  if (task.kind === "interview") return task.interview.title;
  if (task.kind === "booking") return t("bookingTitle");
  if (task.kind === "documents") {
    return t(task.action === "sign" ? "signDocumentsTitle" : "documentsTitle", { count: task.count });
  }
  if (!task.offerTitle) return t("offerTitle");
  return t(task.requiresSignature ? "reviewAndSign" : "reviewOfferTitle", { title: task.offerTitle });
}

const TASK_ANCHOR: Partial<Record<PortalTask["kind"], string>> = {
  documents: "#documents",
  booking: "#interview-times",
};

function taskHref(task: PortalTask): Route {
  return `/portal/applications/${task.applicationId}${TASK_ANCHOR[task.kind] ?? ""}` as Route;
}

/**
 * The one thing that needs the candidate first (`candidateTasks` orders them by
 * deadline): an offer to answer, documents to upload or sign, the next
 * interview, or a calm "nothing to do" with where things stand.
 */
export function PortalNextStep({ step, orgName }: { step: PortalNextStepData; orgName: string }) {
  const t = useTranslations("portal.nextStep");
  if (step.kind === "interview") {
    return (
      <section aria-labelledby="next-step-title" className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="next-step-title" className="text-[13px] font-semibold uppercase tracking-wider text-soft-ink">
            {t("upNext")}
          </h2>
          <Link
            href={taskHref(step)}
            className="truncate text-[13px] text-soft-ink underline-offset-2 hover:text-near-ink hover:underline"
          >
            {step.jobTitle}
          </Link>
        </div>
        {/* Keyed: an open panel or a notice belongs to one interview. */}
        <PortalInterviewItem key={step.interview.id} interview={step.interview} orgName={orgName} />
      </section>
    );
  }

  const action =
    step.kind === "offer"
      ? {
          icon: FileSignature,
          eyebrow: t("actionNeeded"),
          title: taskTitle(t, step),
          body: t(step.requiresSignature ? "offerBody" : "offerReviewBody", { orgName, jobTitle: step.jobTitle }),
          cta: t("reviewOffer"),
          href: taskHref(step),
        }
      : step.kind === "documents"
        ? {
            icon: step.action === "sign" ? FileSignature : Upload,
            eyebrow: t("actionNeeded"),
            title: taskTitle(t, step),
            body: t(step.action === "sign" ? "signDocumentsBody" : "documentsBody", { orgName, jobTitle: step.jobTitle }),
            cta: t(step.action === "sign" ? "signDocuments" : "uploadDocuments"),
            href: taskHref(step),
          }
        : step.kind === "booking"
          ? {
              icon: CalendarDays,
              eyebrow: t("actionNeeded"),
              title: taskTitle(t, step),
              body: t("bookingBody", { orgName, jobTitle: step.jobTitle, interview: step.interviewTitle }),
              cta: t("chooseTime"),
              href: taskHref(step),
            }
          : null;

  if (!action) {
    if (step.kind !== "waiting") return null;
    return (
      <section className="flex items-start gap-4 rounded-2xl border border-hairline bg-card p-5">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-card-inset text-soft-ink">
          <Coffee className="size-5" strokeWidth={1.8} />
        </span>
        <div className="min-w-0">
          <p className="text-[15px] font-semibold text-near-ink">{step.headline}</p>
          <p className="mt-1 text-[13.5px] leading-5 text-soft-ink">{step.body}</p>
          {step.expectation ? (
            <PortalExpectation {...step.expectation} company={orgName} className="mt-4" />
          ) : null}
        </div>
      </section>
    );
  }

  const Icon = action.icon;
  return (
    <section
      className={cn(
        "relative overflow-hidden rounded-2xl bg-near-ink p-5 text-pure-snow sm:p-6",
        "flex flex-col gap-4 sm:flex-row sm:items-center",
      )}
    >
      <span aria-hidden="true" className="pointer-events-none absolute -right-10 -top-16 size-48 rounded-full bg-lime/25 blur-3xl" />
      <span className="relative grid size-11 shrink-0 place-items-center rounded-xl bg-lime text-lime-ink">
        <Icon className="size-5" strokeWidth={1.9} />
      </span>
      <div className="relative min-w-0 flex-1">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-lime">{action.eyebrow}</p>
        <p className="mt-1 text-[17px] font-semibold leading-snug">{action.title}</p>
        <p className="mt-1 text-[13.5px] leading-5 text-pure-snow/70">{action.body}</p>
      </div>
      <Button asChild className="relative shrink-0 bg-lime text-lime-ink hover:bg-lime/90">
        <Link href={action.href}>{action.cta}</Link>
      </Button>
    </section>
  );
}

const TASK_ICON = {
  offer: FileSignature,
  upload: Upload,
  sign: FileSignature,
  booking: CalendarDays,
  interview: CalendarDays,
};

function taskKey(task: PortalTask): string {
  if (task.kind === "interview") return task.interview.id;
  if (task.kind === "booking") return task.invitationId;
  return task.kind === "documents" ? task.action : task.kind;
}

/** Whatever else is waiting on the candidate, in the same order. */
export function PortalMoreTasks({ tasks, timeZone }: { tasks: PortalTask[]; timeZone?: string }) {
  const t = useTranslations("portal.nextStep");
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone });
  return (
    <section aria-labelledby="more-tasks-title" className="space-y-3">
      <h2 id="more-tasks-title" className="text-[13px] font-semibold uppercase tracking-wider text-soft-ink">
        {t("alsoWaiting")}
      </h2>
      <ul className="divide-y divide-hairline rounded-2xl border border-hairline bg-card">
        {tasks.map((task) => {
          const Icon = TASK_ICON[task.kind === "documents" ? task.action : task.kind];
          return (
            <li key={`${task.applicationId}:${taskKey(task)}`}>
              <Link
                href={taskHref(task)}
                className="flex items-center gap-3 rounded-2xl px-4 py-3 transition-colors hover:bg-card-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
              >
                <Icon className="size-4 shrink-0 text-soft-ink" strokeWidth={1.8} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium text-near-ink">{taskTitle(t, task)}</span>
                  <span className="block truncate text-[12.5px] text-soft-ink">{task.jobTitle}</span>
                </span>
                {task.deadline ? (
                  <span className="shrink-0 text-[12.5px] text-soft-ink tabular-nums">
                    {task.kind === "interview" ? date.format(task.deadline) : t("dueBy", { date: date.format(task.deadline) })}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
