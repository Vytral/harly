"use client";

import { HiddenScore, ScoreSummary } from "@/features/evaluations/ui/ScoreSummary";
import { useLocale, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { DocxViewer } from "@/features/candidates/DocxViewer";
import { PdfViewer } from "@/features/candidates/PdfViewer";
import { stageLabel } from "@/features/pipeline/stage-label";
import { formatShort } from "@/lib/date";
import { enumLabels } from "@/lib/enum-labels";

import type { ReviewCard } from "./shared";
import { useViewerTimeZone } from "@/lib/date-hydration";

function resumeKind(resume: NonNullable<ReviewCard["resume"]>): "pdf" | "docx" | "other" {
  const name = resume.name.toLowerCase();
  if (resume.type?.includes("pdf") || name.endsWith(".pdf")) return "pdf";
  if (name.endsWith(".docx")) return "docx";
  return "other";
}

/** The resume beside the decision, or what was read from it when there is no preview. */
export function ReviewResume({ card }: { card: ReviewCard }) {
  const t = useTranslations("features.reviewSession.card");
  const kind = card.resume ? resumeKind(card.resume) : null;

  return (
    <div className="space-y-4">
      {card.resume && kind === "pdf" ? (
        <PdfViewer
          key={card.resume.url}
          fileUrl={card.resume.url}
          fileName={card.resume.name}
          className="h-[70dvh] lg:h-[calc(100dvh-13rem)]"
        />
      ) : card.resume && kind === "docx" ? (
        <DocxViewer
          key={card.resume.url}
          fileUrl={card.resume.url}
          className="h-[70dvh] overflow-auto lg:h-[calc(100dvh-13rem)]"
        />
      ) : null}
      {card.resume ? (
        <a
          href={card.resume.url}
          download={card.resume.name}
          className="inline-block rounded text-[13px] font-medium text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          {t("download", { file: card.resume.name })}
        </a>
      ) : (
        <Card className="gap-2 px-5 py-4 text-sm text-soft-ink">{t("noResume")}</Card>
      )}
      {!card.resume || kind === "other" ? <ParsedResume card={card} /> : null}
    </div>
  );
}

function ParsedResume({ card }: { card: ReviewCard }) {
  const t = useTranslations("features.reviewSession.card");
  const parsed = card.parsed;
  if (!parsed || (!parsed.summary && parsed.skills.length === 0 && parsed.experience.length === 0)) {
    return null;
  }
  return (
    <Card className="gap-3 px-5 py-4 text-sm">
      {parsed.summary ? <p className="leading-6 text-near-ink">{parsed.summary}</p> : null}
      {parsed.experience.length > 0 ? (
        <Section title={t("experience")}>
          <ul className="space-y-1.5">
            {parsed.experience.map((entry, index) => (
              <li key={index}>
                <span className="font-medium text-near-ink">{entry.title}</span>
                <span className="text-soft-ink">
                  {" "}
                  · {entry.company}
                  {entry.period ? ` · ${entry.period}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {parsed.skills.length > 0 ? (
        <Section title={t("skills")}>
          <div className="flex flex-wrap gap-1.5">
            {parsed.skills.map((skill) => (
              <Badge key={skill} variant="neutral" dot={false}>
                {skill}
              </Badge>
            ))}
          </div>
        </Section>
      ) : null}
    </Card>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="type-col-head">{title}</h3>
      {children}
    </section>
  );
}

/** Who they are, what came before and what they answered. The automatic score comes last. */
export function ReviewApplication({
  card,
  headingRef,
}: {
  card: ReviewCard;
  headingRef: React.Ref<HTMLHeadingElement>;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.reviewSession.card");
  const tStatus = useTranslations("features.reviewSession.status");
  const tStages = useTranslations("labels.pipeline.stages");
  const labels = enumLabels(useTranslations("labels.enums"));
  const locale = useLocale();
  const time = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, hour: "numeric", minute: "2-digit" });

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        <UserAvatar name={card.name} src={card.avatarUrl} fallbackSrcs={card.avatarFallbackSrcs} size="lg" />
        <div className="min-w-0 space-y-1">
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="rounded font-display text-[22px] leading-tight text-near-ink outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-near-ink"
          >
            {card.name}
          </h2>
          <p className="text-[13.5px] text-soft-ink">
            {[card.headline, card.location].filter(Boolean).join(" · ")}
          </p>
          <p className="text-[13px] text-soft-ink">
            {card.job.title} · {stageLabel(card.stage.name, tStages)} ·{" "}
            {t("applied", { date: formatShort(new Date(card.appliedAt), locale) })}
            {card.source ? ` · ${t("source", { source: labels.applicationSource(card.source) })}` : ""}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {card.status !== "active" ? <StatusPill size="sm">{tStatus(card.status)}</StatusPill> : null}
            {card.interviewToday ? (
              <StatusPill size="sm" tone="info">
                {t("interviewToday", { time: time.format(new Date(card.interviewToday)) })}
              </StatusPill>
            ) : null}
            {card.tags.map((tag) => (
              <Badge key={tag} variant="neutral" dot={false}>
                {tag}
              </Badge>
            ))}
          </div>
        </div>
      </div>

      {card.history.length > 0 ? (
        <Section title={t("seenBefore")}>
          <ul className="space-y-1.5 rounded-[var(--radius-inner)] bg-card-inset px-3 py-2.5 text-[13px]">
            {card.history.map((item) => (
              <li key={item.applicationId} className="text-near-ink">
                {t("seenItem", {
                  job: item.jobTitle,
                  status: item.status === "active" ? stageLabel(item.stageName, tStages) : tStatus(item.status),
                  date: formatShort(new Date(item.appliedAt), locale),
                })}
                {item.reasonLabel ? <span className="text-soft-ink"> · {item.reasonLabel}</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title={t("answers")}>
        {card.answers.length === 0 && !card.coverLetter ? (
          <p className="text-[13.5px] text-soft-ink">{t("noAnswers")}</p>
        ) : null}
        <dl className="space-y-3 text-[14px]">
          {card.answers.map((item) => (
            <div key={item.id}>
              <dt className="text-[13px] text-soft-ink">{item.label}</dt>
              <dd className="whitespace-pre-line text-near-ink [overflow-wrap:anywhere]">{item.answer}</dd>
            </div>
          ))}
          {card.coverLetter ? (
            <div>
              <dt className="text-[13px] text-soft-ink">{t("coverLetter")}</dt>
              <dd className="whitespace-pre-line text-near-ink [overflow-wrap:anywhere]">{card.coverLetter}</dd>
            </div>
          ) : null}
        </dl>
      </Section>

      {card.evaluationHidden ? (
        <Section title={t("evaluation")}>
          <HiddenScore />
        </Section>
      ) : null}

      {card.evaluation ? (
        <Section title={t("evaluation")}>
          <div className="space-y-1 rounded-[var(--radius-inner)] bg-card-inset px-3 py-2.5 text-[13.5px]">
            <ScoreSummary facts={card.evaluation} />
            {card.evaluation.summary ? (
              <p className="whitespace-pre-line text-near-ink">{card.evaluation.summary}</p>
            ) : null}
            <p className="text-[12.5px] text-soft-ink">{t("evaluationNote")}</p>
          </div>
        </Section>
      ) : null}
    </div>
  );
}
