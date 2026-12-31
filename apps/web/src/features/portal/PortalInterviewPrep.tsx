"use client";

import Link from "next/link";
import type { Route } from "next";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { MapPinIcon, VideoCameraIcon } from "@/components/ui/icons/phosphor";
import { AccommodationContactNote } from "@/features/compliance/AccommodationContactNote";

import type { InterviewPrep } from "./interview-prep";
import {
  AddToCalendar,
  CandidateReplyActions,
  address,
  meetingLink,
  timeRange,
  useLocal,
  useSelfServicePanel,
  useZoneSync,
  zoneName,
} from "./PortalInterviewItem";
import { PortalChangePanel } from "./PortalSelfScheduling";
import { useViewerTimeZone } from "@/lib/date-hydration";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4 sm:px-5">
      <dt className="text-[13px] text-soft-ink">{label}</dt>
      <dd className="min-w-0 break-words text-[14px] font-medium text-near-ink">{children}</dd>
    </div>
  );
}

/** One interview, everything needed to turn up: opened from "Prepare". */
export function PortalInterviewPrep({ prep }: { prep: InterviewPrep }) {
  const viewerZone = useViewerTimeZone();
  const { interview, state, orgName: name } = prep;
  const t = useTranslations("portal.interviewPrep");
  const tInterview = useTranslations("portal.interview");
  const tBooking = useTranslations("features.scheduling.public");
  const locale = useLocale();
  const { panel, notice, noticeRef, actions, panelProps } = useSelfServicePanel();
  useZoneSync();

  const orgName = name ?? t("companyFallback");
  const live = state === "upcoming" || state === "in_progress";
  const date = useLocal(
    () => new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "full" }).format(interview.scheduledAt),
    "",
  );
  const time = useLocal(
    () => `${timeRange(interview.scheduledAt, interview.durationMins, locale)} ${zoneName(interview.scheduledAt, locale)}`,
    "",
  );
  const zone = useLocal(() => Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " "), "");
  const link = meetingLink(interview);
  const place = address(interview);
  const onsite = interview.mode === "onsite";

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link
        href={`/portal/applications/${prep.applicationId}` as Route}
        className="inline-block rounded-md py-1 text-[13px] font-medium text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        {t("back")}
      </Link>

      <header>
        <h1 className="break-words text-[26px] font-semibold tracking-tight text-near-ink sm:text-[30px]">
          {interview.title}
        </h1>
        <p className="mt-1 text-[14px] text-soft-ink">
          {prep.jobTitle} · {orgName}
        </p>
      </header>

      {state === "upcoming" ? null : (
        <p role="status" className="rounded-2xl border border-hairline bg-card-inset p-4 text-[14px] font-medium text-near-ink">
          {t(`states.${state}`)}
        </p>
      )}
      {prep.moved ? (
        <p role="status" className="rounded-2xl border border-hairline bg-card-inset p-4 text-[14px] text-near-ink">
          {t("moved")}
        </p>
      ) : null}

      <dl className="divide-y divide-hairline rounded-2xl border border-hairline bg-card">
        <Fact label={t("date")}>
          <time dateTime={interview.scheduledAt.toISOString()} className="block min-h-10 tabular-nums">
            <span className="block">{date}</span>
            <span className="block">{time}</span>
          </time>
          {zone ? <span className="mt-1 block text-[13px] font-normal text-soft-ink">{t("zone", { zone })}</span> : null}
        </Fact>
        <Fact label={t("duration")}>{tInterview("duration", { count: interview.durationMins })}</Fact>
        <Fact label={t("format")}>
          {tInterview(interview.mode === "phone" ? "phone" : onsite ? "onSite" : "video")}
        </Fact>
        {place ? <Fact label={t("where")}>{place}</Fact> : null}
        {live && !link && !place && interview.mode === "video" ? (
          <Fact label={t("where")}>{t("noLink")}</Fact>
        ) : null}
        {interview.interviewerName ? (
          <Fact label={t("people")}>{interview.interviewerName}</Fact>
        ) : null}
      </dl>

      {live ? (
        <div className="flex flex-wrap items-center gap-2">
          {link ? (
            <Button asChild>
              <a href={link} target="_blank" rel="noopener noreferrer">
                <VideoCameraIcon />
                {tInterview("join")}
              </a>
            </Button>
          ) : null}
          {place && onsite ? (
            <Button variant="outline" asChild>
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <MapPinIcon />
                {tInterview("directions")}
              </a>
            </Button>
          ) : null}
          <AddToCalendar interview={interview} orgName={orgName} />
          {state === "upcoming" ? <CandidateReplyActions interview={interview} {...actions} /> : null}
        </div>
      ) : null}
      {notice ? (
        <p ref={noticeRef} tabIndex={-1} role="status" className="rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm text-near-ink">
          {tBooking(notice === "moved" ? "movedNotice" : "changed")}
        </p>
      ) : null}
      {panel && state === "upcoming" ? <PortalChangePanel {...panelProps(panel)} /> : null}

      {interview.candidateMessage ? (
        <section aria-labelledby="expect-title" className="space-y-2">
          <h2 id="expect-title" className="text-[17px] font-semibold text-near-ink">
            {t("whatToExpect")}
          </h2>
          <p className="whitespace-pre-line break-words rounded-2xl border border-hairline bg-card p-4 text-[14px] leading-6 text-near-ink sm:p-5">
            {interview.candidateMessage}
          </p>
        </section>
      ) : null}

      {prep.accommodationContact ? (
        <AccommodationContactNote
          contact={prep.accommodationContact}
          className="rounded-2xl border border-hairline bg-card p-4 text-[14px] sm:p-5"
        />
      ) : null}
    </div>
  );
}
