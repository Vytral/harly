"use client";

import { useState, useTransition, type CSSProperties, type ReactNode } from "react";
import type { Route } from "next";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Clock } from "lucide-react";

import { Card } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { ApplicationFocusSelector } from "@/features/candidates/ApplicationFocusSelector";
import { AssignOwnerDialog } from "@/features/candidates/AssignOwnerDialog";
import {
  withFocusParam,
  type ProfileApplicationOption,
} from "@/features/candidates/application-focus";
import type { ApplicationSummary } from "@/features/candidates/application-summary";
import { openProfileTab } from "@/features/candidates/profile-tab";
import { useApplicationStatusLabel, useStageLabel } from "@/features/pipeline/use-labels";
import type { ApplicationRejectionSummary } from "@/features/rejection-reasons/RejectionReasonTag";
import { RelativeTime, ShortDate, ShortTime } from "@/lib/date-hydration";
import { useEnumLabels } from "@/lib/enum-labels";
import { applicationTone, offerTone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

export type SummaryStripApplication = {
  id: string;
  jobTitle: string;
  status: ProfileApplicationOption["status"];
  currentStageName: string | null;
  source: string | null;
  appliedAt: string;
  /** When it entered its current stage: for a hired or withdrawn application, when that happened. */
  stageEnteredAt: string | null;
  ownerId: string | null;
  ownerName: string | null;
  ownerImage?: string | null;
  rejection: ApplicationRejectionSummary | null;
};

/**
 * The application in focus at a glance, under the candidate header: which
 * application, its stage and days there against the stage's SLA (or its
 * outcome once closed), the owner (editable in place), the next interview or
 * one that needs an outcome, interview feedback, the offer and the last
 * activity. Each fact appears once on the page; the chips open the tab that
 * holds the detail.
 */
export function ApplicationSummaryStrip({
  candidateName,
  applications,
  application,
  summary,
  showOffer,
  canAssignOwner,
}: {
  candidateName: string;
  /** Every visible application: the selector and the "other applications" line. */
  applications: readonly ProfileApplicationOption[];
  application: SummaryStripApplication;
  summary: ApplicationSummary;
  /** The offer step applies (an offer exists or the application reached it) and the viewer may see offers. */
  showOffer: boolean;
  canAssignOwner: boolean;
}) {
  const t = useTranslations("features.candidates.summaryStrip");
  const tOffer = useTranslations("features.offers.offersPanel");
  const stageLabel = useStageLabel();
  const statusLabel = useApplicationStatusLabel();
  const labels = useEnumLabels();
  const [ownerOpen, setOwnerOpen] = useState(false);
  const active = application.status === "active";
  const others = applications.filter((option) => option.applicationId !== application.id);

  const stageCell = active ? (
    <Cell label={t("stage")}>
      <Value>{application.currentStageName ? stageLabel(application.currentStageName) : "—"}</Value>
      {summary.daysInStage !== null ? (
        <Hint
          className={cn(summary.overSla && "font-medium text-warning-ink")}
          title={summary.overSla ? t("overSlaTitle", { days: summary.slaDays }) : undefined}
        >
          {summary.overSla ? <Clock aria-hidden className="size-3.5 shrink-0" /> : null}
          {t("daysInStage", { days: summary.daysInStage, sla: summary.slaDays })}
        </Hint>
      ) : null}
    </Cell>
  ) : (
    <Cell label={t("outcome")}>
      <StatusPill tone={applicationTone(application.status) ?? "neutral"} size="sm">
        {statusLabel(application.status)}
      </StatusPill>
      <Hint>
        <OutcomeLine application={application} />
      </Hint>
    </Cell>
  );

  const interview = summary.interview;
  const interviewCell = (
    <Cell label={interview.kind === "needsOutcome" ? t("interview") : t("nextInterview")}>
      {interview.kind === "needsOutcome" ? (
        <>
          <button
            type="button"
            onClick={() => openProfileTab("interviews")}
            className="w-fit rounded-full outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            <StatusPill tone="warning" size="sm">
              {t("needsOutcome", { count: interview.count })}
            </StatusPill>
          </button>
          <Hint>
            {t.rich("endedOn", {
              date: () => <ShortDate value={interview.interview.scheduledAt} />,
            })}
          </Hint>
        </>
      ) : interview.kind === "upcoming" ? (
        <>
          <Value>
            <ShortDate value={interview.interview.scheduledAt} />
            {", "}
            <ShortTime value={interview.interview.scheduledAt} />
          </Value>
          {interview.interview.interviewerName ? (
            <Hint>
              <UserAvatar
                name={interview.interview.interviewerName}
                src={interview.interview.interviewerImage}
                size="sm"
                className="size-4 text-[8px]"
              />
              {t("with", { name: interview.interview.interviewerName })}
            </Hint>
          ) : null}
        </>
      ) : (
        <Empty>{active ? t("noneScheduled") : "—"}</Empty>
      )}
    </Cell>
  );

  return (
    <Card className="gap-0 py-0" aria-label={t("label")}>
      <dl
        style={{ "--strip-cells": showOffer ? 6 : 5 } as CSSProperties}
        className="grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-[minmax(14rem,1.6fr)_repeat(var(--strip-cells),minmax(0,1fr))]"
      >
        <Cell label={t("application")}>
          <ApplicationFocusSelector
            applications={applications}
            focusedApplicationId={application.id}
            className="h-7 max-w-full px-2.5"
          />
          <Hint>
            {application.source ? `${labels.applicationSource(application.source)} · ` : ""}
            {t.rich("applied", { date: () => <ShortDate value={application.appliedAt} /> })}
          </Hint>
        </Cell>
        {stageCell}
        <Cell label={t("owner")}>
          {canAssignOwner ? (
            <button
              type="button"
              onClick={() => setOwnerOpen(true)}
              aria-label={
                application.ownerName
                  ? t("changeOwner", { name: application.ownerName })
                  : t("assignOwner")
              }
              className={cn(
                "inline-flex w-fit max-w-full items-center gap-2 rounded-full text-body outline-none transition-colors focus-visible:ring-2 focus-visible:ring-near-ink",
                application.ownerName
                  ? "text-near-ink hover:text-soft-ink"
                  : "h-7 border border-dashed border-mist-border px-2.5 text-small text-soft-ink hover:border-near-ink hover:text-near-ink",
              )}
            >
              {application.ownerName ? (
                <OwnerIdentity name={application.ownerName} image={application.ownerImage} />
              ) : (
                t("assignOwner")
              )}
            </button>
          ) : application.ownerName ? (
            <span className="inline-flex max-w-full items-center gap-2 text-body text-near-ink">
              <OwnerIdentity name={application.ownerName} image={application.ownerImage} />
            </span>
          ) : (
            <Empty>{t("noOwner")}</Empty>
          )}
        </Cell>
        {interviewCell}
        <Cell label={t("feedback")}>
          {summary.feedback ? (
            <>
              <Value>
                {t("feedbackCount", {
                  submitted: summary.feedback.submitted,
                  expected: summary.feedback.expected,
                })}
              </Value>
              <Hint>
                {summary.feedback.submitted === summary.feedback.expected
                  ? t("feedbackComplete")
                  : t("feedbackMissing", {
                      count: summary.feedback.expected - summary.feedback.submitted,
                    })}
              </Hint>
            </>
          ) : (
            <Empty>{t("noFeedbackAsked")}</Empty>
          )}
        </Cell>
        {showOffer ? (
          <Cell label={t("offer")}>
            {summary.offer ? (
              <>
                <button
                  type="button"
                  onClick={() => openProfileTab("offers")}
                  className="w-fit rounded-full outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                  aria-label={t("openOffer")}
                >
                  <StatusPill
                    tone={
                      summary.offer.approvalStatus === "pending"
                        ? "info"
                        : offerTone(summary.offer.status, { expiresAt: summary.offer.expiresAt })
                    }
                    size="sm"
                  >
                    {summary.offer.approvalStatus === "pending" && summary.offer.status === "draft"
                      ? tOffer("waitingForApproval")
                      : tOffer(`statusLabel.${summary.offer.status}`)}
                  </StatusPill>
                </button>
                {summary.offer.status === "sent" && summary.offer.expiresAt ? (
                  <Hint>
                    {t.rich("respondBy", {
                      date: () => <ShortDate value={summary.offer!.expiresAt!} />,
                    })}
                  </Hint>
                ) : null}
              </>
            ) : (
              <Empty>{t("noOffer")}</Empty>
            )}
          </Cell>
        ) : null}
        <Cell label={t("lastActivity")}>
          {summary.lastActivityAt ? (
            <button
              type="button"
              onClick={() => openProfileTab("activity")}
              className="w-fit rounded-sm text-left text-body text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
            >
              <RelativeTime value={summary.lastActivityAt} />
            </button>
          ) : (
            <Empty>{t("noActivity")}</Empty>
          )}
        </Cell>
      </dl>
      {others.length > 0 ? <OtherApplications others={others} /> : null}
      {canAssignOwner ? (
        <AssignOwnerDialog
          open={ownerOpen}
          onOpenChange={setOwnerOpen}
          applicationIds={[application.id]}
          subject={`${candidateName} (${application.jobTitle})`}
          currentOwnerId={application.ownerId}
        />
      ) : null}
    </Card>
  );
}

/** "Rejected Nov 28 by Alex M. · Not a fit", "Hired Nov 30", "No reason recorded". */
function OutcomeLine({ application }: { application: SummaryStripApplication }) {
  const t = useTranslations("features.candidates.summaryStrip");
  if (application.status === "rejected") {
    const rejection = application.rejection;
    const at = rejection?.rejectedAt ?? application.stageEnteredAt;
    return (
      <>
        {at ? <ShortDate value={at} /> : null}
        {rejection?.rejectedByName ? ` · ${t("by", { name: rejection.rejectedByName })}` : ""}
        {" · "}
        {rejection?.reasonLabel ?? t("noReason")}
      </>
    );
  }
  return application.stageEnteredAt ? <ShortDate value={application.stageEnteredAt} /> : null;
}

/** One line under the strip when the candidate has other applications: where each stands, one click to switch. */
function OtherApplications({ others }: { others: readonly ProfileApplicationOption[] }) {
  const t = useTranslations("features.candidates.summaryStrip");
  const stageLabel = useStageLabel();
  const statusLabel = useApplicationStatusLabel();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  return (
    <div
      aria-busy={pending}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-hairline px-5 py-2.5 text-small text-soft-ink"
    >
      <span>{t("otherApplications", { count: others.length })}</span>
      {others.map((option, index) => (
        <span key={option.applicationId} className="inline-flex items-center gap-2">
          {index > 0 ? <span aria-hidden className="text-faint-ink">·</span> : null}
          <button
            type="button"
            onClick={() =>
              startTransition(() => {
                router.replace(
                  `${pathname}${withFocusParam(window.location.search, option.applicationId)}` as Route,
                  { scroll: false },
                );
              })
            }
            className="rounded-sm font-medium text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            {option.jobTitle}
          </button>
          <span>
            {option.status === "active" && option.currentStageName
              ? stageLabel(option.currentStageName)
              : statusLabel(option.status)}
          </span>
        </span>
      ))}
    </div>
  );
}

/** The owner as a person: photo (or initials) and name. */
function OwnerIdentity({ name, image }: { name: string; image?: string | null }) {
  return (
    <>
      <UserAvatar name={name} src={image} size="sm" className="size-6 text-[9px]" />
      <span className="truncate font-medium">{name}</span>
    </>
  );
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-caption text-soft-ink">{label}</dt>
      <dd className="flex min-w-0 flex-col items-start gap-0.5">{children}</dd>
    </div>
  );
}

function Value({ children }: { children: ReactNode }) {
  return <span className="max-w-full truncate text-body font-medium text-near-ink tabular-nums">{children}</span>;
}

function Hint({
  children,
  className,
  title,
}: {
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn("inline-flex max-w-full items-center gap-1 truncate text-caption text-soft-ink tabular-nums", className)}
    >
      {children}
    </span>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <span className="text-body text-faint-ink">{children}</span>;
}
