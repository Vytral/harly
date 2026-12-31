"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft, Printer } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DocxViewer } from "@/features/candidates/DocxViewer";
import { PdfViewer } from "@/features/candidates/PdfViewer";
import type { CriteriaPlan } from "@/features/evaluations/ui/CriteriaFields";
import { ScorecardForm } from "@/features/evaluations/ui/ScorecardForm";
import type { InterviewKitView } from "@/features/interview-kits/service";
import { interviewFeedbackBlock } from "@/features/applications/next-steps";
import { interviewTypeLabel } from "@/features/interviews/shared";
import { cn } from "@/lib/utils";

import { DelicateWarning } from "./KitQuestions";
import { useViewerTimeZone } from "@/lib/date-hydration";

/** One interview's kit beside the resume. On a phone the two are tabs. */
export function InterviewKit({ view, now }: { view: InterviewKitView; now: string }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.interviewKits.view");
  const ilt = useTranslations("labels.interviews");
  const locale = useLocale();
  const [tab, setTab] = useState<"kit" | "resume">("kit");
  const { interview } = view;
  const planned = view.items.reduce((sum, item) => sum + (item.minutes ?? 0), 0);
  const block = interviewFeedbackBlock(
    { status: interview.status, scheduledAt: interview.scheduledAt, durationMins: interview.durationMins },
    new Date(now),
  );
  const byKey = new Map(view.items.map((item) => [item.key, item]));

  function detail(key: string) {
    const item = byKey.get(key);
    if (!item || (!item.questions.length && !item.minutes && !item.gap)) return null;
    return (
      <>
        {item.minutes || item.gap ? (
          <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
            {item.minutes ? <span>{t("minutes", { count: item.minutes })}</span> : null}
            {item.gap ? <span>{t("gap")}</span> : null}
          </p>
        ) : null}
        {item.questions.length ? (
          <ul className="list-disc space-y-1.5 pl-4 text-body text-near-ink">
            {item.questions.map((question, index) => (
              <li key={index} className="break-words hyphens-auto">
                {question}
                <DelicateWarning text={question} />
              </li>
            ))}
          </ul>
        ) : null}
      </>
    );
  }

  const plan: CriteriaPlan = {
    order: view.items.map((item) => item.key),
    detail,
    otherHeading: t("otherCriteria"),
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4">
      <header className="space-y-2">
        <Link
          href={`/dashboard/candidates/${view.candidate.id}` as Route}
          className="inline-flex max-w-full items-center gap-1.5 rounded text-[13px] font-medium text-soft-ink outline-none hover:text-near-ink focus-visible:ring-2 focus-visible:ring-near-ink print:hidden"
        >
          <ArrowLeft className="size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{view.candidate.name}</span>
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h1 className="break-words font-display text-page text-near-ink [hyphens:auto]">{t("title")}</h1>
            <p className="break-words text-[13.5px] text-soft-ink">
              {[
                view.candidate.name,
                view.job.title,
                interview.title ?? interviewTypeLabel(interview.type, ilt),
              ].join(" · ")}
            </p>
            <p className="text-[13.5px] text-soft-ink">
              {new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }).format(
                new Date(interview.scheduledAt),
              )}
              {" · "}
              {t("minutes", { count: interview.durationMins })}
              {planned ? ` · ${t("planned", { count: planned })}` : ""}
            </p>
          </div>
          <Button variant="outline" size="sm" className="print:hidden" onClick={() => window.print()}>
            <Printer className="size-4" />
            {t("print")}
          </Button>
        </div>
      </header>

      <div role="tablist" aria-label={t("title")} className="grid grid-cols-2 gap-2 lg:hidden print:hidden">
        {(["kit", "resume"] as const).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`tab-${name}`}
            aria-selected={tab === name}
            aria-controls={`panel-${name}`}
            onClick={() => setTab(name)}
            className={cn(
              "rounded-full border px-3 py-2 text-body font-medium outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
              tab === name ? "border-near-ink bg-near-ink text-pure-snow" : "border-mist-border text-soft-ink",
            )}
          >
            {t(`tabs.${name}`)}
          </button>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-2 print:block">
        <Card
          id="panel-kit"
          className={cn("min-w-0 gap-4 p-4 sm:p-5 print:shadow-none", tab === "kit" ? "" : "max-lg:hidden")}
        >
          {view.intro ? (
            <div className="space-y-1">
              <p className="whitespace-pre-line break-words text-body text-near-ink hyphens-auto">{view.intro}</p>
              <DelicateWarning text={view.intro} />
            </div>
          ) : null}
          {!view.hasKit ? <p className="text-xs text-muted-foreground">{t("noKit")}</p> : null}
          {view.mayGiveFeedback ? (
            <>
              <p className="text-xs text-muted-foreground print:hidden">{t("notesPrivate")}</p>
              <ScorecardForm
                key={view.interview.id}
                candidateId={view.candidate.id}
                workspaceId={view.workspaceId}
                applicationId={view.applicationId}
                interviewId={view.interview.id}
                initial={view.myFeedback}
                plan={plan}
                footer={({ submit, isPending }) => (
                  <div className="flex flex-wrap items-center justify-end gap-3 print:hidden">
                    {block ? <p className="min-w-0 text-xs text-muted-foreground">{t(`blocked.${block}`)}</p> : null}
                    <Button onClick={submit} disabled={isPending || block !== null}>
                      {isPending ? t("saving") : t("submit")}
                    </Button>
                  </div>
                )}
              />
            </>
          ) : (
            <ReadOnlyCriteria view={view} detail={detail} />
          )}
        </Card>

        <div
          id="panel-resume"
          className={cn("min-w-0 space-y-3 print:hidden", tab === "resume" ? "" : "max-lg:hidden")}
        >
          <Resume resume={view.resume} />
        </div>
      </div>
    </div>
  );
}

function ReadOnlyCriteria({
  view,
  detail,
}: {
  view: InterviewKitView;
  detail: (key: string) => React.ReactNode;
}) {
  return (
    <ul className="space-y-3">
      {view.items.map(({ key }) => {
        const criterion = view.criteria?.items.find((item) => item.key === key);
        if (!criterion) return null;
        return (
          <li key={key} className="space-y-2 rounded-[var(--radius-inner)] bg-card-inset p-3">
            <p className="break-words text-body font-medium text-near-ink">{criterion.label}</p>
            {criterion.guidance ? (
              <p className="whitespace-pre-line break-words text-xs text-muted-foreground">{criterion.guidance}</p>
            ) : null}
            {detail(key)}
          </li>
        );
      })}
    </ul>
  );
}

function Resume({ resume }: { resume: InterviewKitView["resume"] }) {
  const t = useTranslations("features.interviewKits.view");
  if (!resume) return <Card className="px-5 py-4 text-sm text-soft-ink">{t("noResume")}</Card>;
  const name = resume.name.toLowerCase();
  const height = "h-[70dvh] lg:h-[calc(100dvh-13rem)]";
  return (
    <>
      {resume.type?.includes("pdf") || name.endsWith(".pdf") ? (
        <PdfViewer fileUrl={resume.url} fileName={resume.name} className={height} />
      ) : name.endsWith(".docx") ? (
        <DocxViewer fileUrl={resume.url} className={cn(height, "overflow-auto")} />
      ) : null}
      <a
        href={resume.url}
        download={resume.name}
        className="inline-block break-all rounded text-[13px] font-medium text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        {t("download", { file: resume.name })}
      </a>
    </>
  );
}
