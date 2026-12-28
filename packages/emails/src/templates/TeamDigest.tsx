import { Button, Heading, Link, Section, Text } from "react-email";

import { emailTranslator } from "../i18n";
import { EmailFallbackLink } from "./EmailFallbackLink";
import { HarlyLayout, type WorkspaceEmailBranding } from "./HarlyLayout";

export type TeamDigestLine = {
  section: "needsYou" | "jobs" | "following" | "other";
  /** A `notifications.type`. */
  type: string;
  /** Present when the line is about someone; `name` is null when it is not shown. */
  candidate?: { name: string | null };
  job: string | null;
  actor: string | null;
  url: string;
  /** How many times it happened. */
  count: number;
};

export type TeamDigestProps = {
  locale?: string | null;
  workspaceName: string;
  /** Already ordered by section. */
  lines: TeamDigestLine[];
  /** Lines beyond the ones listed. */
  more: number;
  dashboardUrl: string;
  /** Where the reader changes what reaches them. */
  preferencesUrl: string;
  branding?: WorkspaceEmailBranding;
};

/** Copy keyed by notification type, so its keys are built, not literal. */
type Copy = (key: string, values?: Record<string, string | number>) => string;

const translator = (locale?: string | null) => emailTranslator(locale) as unknown as Copy;

const TYPES = new Set([
  "application_created",
  "application_assigned",
  "application_stage_changed",
  "application_status_changed",
  "application_hired",
  "application_rejected",
  "application_withdrawn",
  "candidate_created",
  "candidate_duplicate_detected",
  "candidate_message",
  "candidate_response_overdue",
  "candidate_resume_updated",
  "candidate_withdrew",
  "candidate_request",
  "email_received",
  "evaluation_completed",
  "evaluation_run_completed",
  "application_owner_changed",
  "candidate_tag_added",
  "candidate_tag_removed",
  "candidate_updated",
  "candidate_referred",
  "candidate_referral_deleted",
  "task_created",
  "task_updated",
  "task_deleted",
  "job_updated",
  "evaluation_reviewed",
  "webhook_received",
  "criteria_published",
  "interview_booked",
  "interview_candidate_moved",
  "interview_candidate_canceled",
  "ai_budget_threshold",
  "bulk_stopped",
  "bulk_completed",
  "import_finished",
  "import_ready_to_review",
  "evaluation_run_finished",
  "feedback_all_submitted",
  "integration_needs_reconnect",
  "feedback_requested",
  "feedback_requested_many",
  "feedback_reminder",
  "interview_feedback_due",
  "interview_scheduled",
  "interview_rescheduled",
  "interview_canceled",
  "interview_completed",
  "interview_no_show",
  "interview_reschedule_requested",
  "interview_times_needed",
  "interview_invitation_expired",
  "interview_effects_failed",
  "interview_calendar_unreadable",
  "interview_interviewer_unavailable",
  "job_published",
  "job_closed",
  "job_team_added",
  "job_approval_requested",
  "offer_approval_requested",
  "offer_accepted",
  "offer_declined",
  "privacy_request",
  "report_schedule_failing",
  "webhook_paused",
  "scorecard_submitted",
  "task_assigned",
  "task_due",
  "task_completed",
  "workflow_alert",
  "automation_team_notice",
  "automation_failing",
  "automation_needs_reconciliation",
  "automation_approval_requested",
  "automation_approval_expiring",
]);

const GROUPS: [RegExp, string][] = [
  [/^job_approval_/, "job_approval_answered"],
  [/^offer_approval_/, "offer_approval_answered"],
  [/^offer_/, "offer_update"],
  [/^document_/, "document_update"],
  [/^email_/, "email_problem"],
];

/** The copy of a notification type; "update" says nothing about what happened. */
export function teamDigestLabel(type: string): string {
  const key = type.replaceAll(".", "_");
  return TYPES.has(key) ? key : (GROUPS.find(([pattern]) => pattern.test(key))?.[1] ?? "update");
}

function what(t: Copy, line: TeamDigestLine): string {
  if (line.type === "note.mentioned") {
    return line.actor
      ? t("teamDigest.mentionedBy", { actor: line.actor })
      : t("teamDigest.mentioned");
  }
  return t(`teamDigest.types.${teamDigestLabel(line.type)}`);
}

const nameOf = (t: Copy, line: TeamDigestLine) =>
  line.candidate ? (line.candidate.name ?? t("teamDigest.aCandidate")) : null;

export function teamDigestSubject({
  locale,
  workspaceName,
  lines,
  more,
}: Pick<TeamDigestProps, "locale" | "workspaceName" | "lines" | "more">) {
  const t = translator(locale);
  const [first] = lines;
  const single = lines.length === 1 && more === 0;
  if (first && single && first.type === "note.mentioned" && first.actor) {
    const candidate = nameOf(t, first);
    if (candidate) return t("teamDigest.subject.mention", { actor: first.actor, candidate });
  }
  const applications = lines.every(
    (line) => line.type === "application.created" && line.job === first?.job,
  );
  const count = lines.reduce((sum, line) => sum + line.count, 0) + more;
  return applications && first?.job
    ? t("teamDigest.subject.applications", { count, job: first.job })
    : t("teamDigest.subject.updates", { count, workspace: workspaceName });
}

const SECTIONS = ["needsYou", "jobs", "following", "other"] as const;

/** A batch or digest for one member. Every line is text with its own link. */
export function TeamDigest(props: TeamDigestProps) {
  const { locale, workspaceName, lines, more, dashboardUrl, preferencesUrl, branding } = props;
  const t = translator(locale);
  return (
    <HarlyLayout preview={teamDigestSubject(props)} locale={locale} branding={branding}>
      <Heading
        as="h1"
        className="text-[28px] leading-[1.15] tracking-[-0.5px] font-inter text-fg m-0 mb-3.5 font-medium"
      >
        {t("teamDigest.heading")}
      </Heading>
      <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-4">
        {t("teamDigest.intro", { workspace: workspaceName })}
      </Text>
      {SECTIONS.map((section) => {
        const own = lines.filter((line) => line.section === section);
        if (own.length === 0) return null;
        return (
          <Section key={section} className="mt-4">
            <Heading
              as="h2"
              className="text-[16px] leading-[1.4] font-inter text-fg m-0 mb-2 font-semibold"
            >
              {t(`teamDigest.sections.${section}`)}
            </Heading>
            {own.map((line) => {
              const label = what(t, line);
              const name = nameOf(t, line) ?? line.job;
              return (
                <Text
                  key={`${line.type}:${line.url}`}
                  className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mb-2"
                >
                  <Link href={line.url} className="text-fg underline">
                    {name ? `${label}: ${name}` : label}
                  </Link>
                  {line.candidate && line.job ? ` · ${line.job}` : null}
                  {line.count > 1 ? ` · ${t("teamDigest.times", { count: line.count })}` : null}
                </Text>
              );
            })}
          </Section>
        );
      })}
      {more > 0 ? (
        <Text className="text-[14px] leading-[1.5] font-inter text-fg-2 m-0 mt-2">
          {t("teamDigest.more", { count: more })}
        </Text>
      ) : null}
      <Section className="mt-5">
        <Button
          href={dashboardUrl}
          className="bg-brand text-[14px] leading-[1.5] font-inter text-fg-inverted inline-block border-none px-4 py-2.5 text-center box-border no-underline"
        >
          {t("teamDigest.open")}
        </Button>
        <EmailFallbackLink url={dashboardUrl} locale={locale} />
      </Section>
      <Text className="text-[13px] leading-[1.5] font-inter text-fg-3 m-0 mt-5">
        <Link href={preferencesUrl} className="text-fg-3 underline">
          {t("teamDigest.preferences")}
        </Link>
      </Text>
    </HarlyLayout>
  );
}

TeamDigest.PreviewProps = {
  workspaceName: "Acme Inc.",
  lines: [
    {
      section: "needsYou",
      type: "note.mentioned",
      candidate: { name: "Ava Thompson" },
      job: null,
      actor: "Sam Rivera",
      url: "https://app.harly.dev/dashboard/candidates/123",
      count: 1,
    },
    {
      section: "jobs",
      type: "application.created",
      candidate: { name: "Noah Kim" },
      job: "Product Designer",
      actor: null,
      url: "https://app.harly.dev/dashboard/candidates/456",
      count: 1,
    },
  ],
  more: 0,
  dashboardUrl: "https://app.harly.dev/dashboard",
  preferencesUrl: "https://app.harly.dev/account#notifications",
} satisfies TeamDigestProps;
