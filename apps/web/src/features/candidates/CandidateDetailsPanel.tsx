"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp, UserRound } from "lucide-react";

import type {
  CandidateEducationEntry,
  CandidateExperienceEntry,
  ResumeEducationItem,
  ResumeExperienceItem,
} from "@harly/db";

import {
  CandidateFileUpload,
  type CandidateFileItem,
} from "@/features/candidates/CandidateFileUpload";
import { EducationList } from "@/features/candidates/EducationList";
import { ExperienceTimeline } from "@/features/candidates/ExperienceTimeline";
import type { ApplicationRejectionSummary } from "@/features/rejection-reasons/RejectionReasonTag";
import { Card } from "@/components/ui/card";
import { IconTile } from "@/components/ui/icon-tile";
import { Badge } from "@/components/ui/badge";

type Application = {
  id: string;
  jobId: string;
  jobTitle: string;
  currentStageName: string | null;
  status: string;
  appliedAt: string;
  source: string | null;
  rejection?: ApplicationRejectionSummary | null;
  answers: Array<{ id: string; label: string; type: string; answer: string }>;
};

function SectionLabel({
  children,
  meta,
}: {
  children: React.ReactNode;
  meta?: React.ReactNode;
}) {
  return (
    <h3 className="flex items-baseline gap-2 text-small font-semibold text-near-ink">
      <span>{children}</span>
      {meta ? <span className="font-normal text-soft-ink">{meta}</span> : null}
    </h3>
  );
}

function Section({
  children,
  hidden,
}: {
  children: React.ReactNode;
  hidden?: boolean;
}) {
  if (hidden) return null;
  return <section className="px-5 py-5">{children}</section>;
}

function SkillsList({ skills }: { skills: string[] }) {
  if (skills.length === 0) return null;
  const visible = skills.slice(0, 18);
  const overflow = skills.length - visible.length;
  return (
    <div className="flex flex-wrap gap-2">
      {visible.map((skill) => (
        <Badge key={skill} variant="outline" className="font-normal text-foreground/80">
          {skill}
        </Badge>
      ))}
      {overflow > 0 ? (
        <Badge variant="outline">+{overflow}</Badge>
      ) : null}
    </div>
  );
}

function ExperienceHeadline({ years }: { years: number | null }) {
  const t = useTranslations("candidates.detailsPanel");
  if (years === null) return null;
  return (
    <p className="text-body font-medium text-near-ink">
      {t("yearsExperience", { count: years })}
    </p>
  );
}

export type CandidateDetailsPanelProps = {
  candidateId: string;
  workspaceId: string;
  files: CandidateFileItem[];
  applications: Application[];
  summary: string | null;
  educationEntries: CandidateEducationEntry[];
  experienceEntries: CandidateExperienceEntry[];
};

export function CandidateDetailsPanel({
  candidateId,
  workspaceId,
  files,
  applications,
  summary,
  educationEntries,
  experienceEntries,
}: CandidateDetailsPanelProps) {
  const t = useTranslations("candidates.detailsPanel");
  const [open, setOpen] = useState(true);
  const latestFile = files[0] ?? null;
  const resumeSummary = latestFile?.parsedSummary ?? null;
  const profileSummary = summary ?? resumeSummary;
  const skills = latestFile?.parsedSkills ?? [];
  const experienceYears = latestFile?.parsedExperienceYears ?? null;
  const resumeExperience: ResumeExperienceItem[] = latestFile?.parsedExperience ?? [];
  const resumeEducation: ResumeEducationItem[] = latestFile?.parsedEducationItems ?? [];
  const experience =
    experienceEntries.length > 0 ? experienceEntries : resumeExperience;
  const education = educationEntries.length > 0 ? educationEntries : resumeEducation;
  const educationFallback = latestFile?.parsedEducation ?? null;
  const applicationsWithAnswers = applications.filter(
    (application) => application.answers.length > 0,
  );

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-card-inset/60"
        aria-expanded={open}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <IconTile icon={UserRound} />
          <span className="text-title font-semibold text-near-ink">{t("profile")}</span>
        </span>
        {open ? (
          <ChevronUp className="size-4 text-muted-foreground" />
        ) : (
          <ChevronDown className="size-4 text-muted-foreground" />
        )}
      </button>

      {open ? (
        <div className="divide-y divide-hairline border-t border-hairline">
          <Section>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <SectionLabel>{t("resume")}</SectionLabel>
              <p className="text-xs text-muted-foreground">
                {t("fileCount", { count: files.length })}
              </p>
            </div>
            <div className="mt-4">
              <CandidateFileUpload
                candidateId={candidateId}
                workspaceId={workspaceId}
                initialFiles={files}
              />
            </div>
          </Section>

          <Section hidden={!profileSummary}>
            <SectionLabel>{t("profileSummary")}</SectionLabel>
            <p className="mt-3 max-w-4xl text-sm leading-6 text-foreground/85">
              {profileSummary}
            </p>
          </Section>

          <Section hidden={!summary || !resumeSummary || summary === resumeSummary}>
            <SectionLabel>{t("resumeSummary")}</SectionLabel>
            <p className="mt-3 max-w-4xl text-sm leading-6 text-foreground/85">
              {resumeSummary}
            </p>
          </Section>

          <Section hidden={experience.length === 0}>
            <SectionLabel meta={t("entryCount", { count: experience.length })}>
              {t("workExperience")}
            </SectionLabel>
            <div className="mt-4">
              <ExperienceTimeline experience={experience} />
            </div>
          </Section>

          <Section
            hidden={education.length === 0 && !educationFallback && experienceYears === null}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <SectionLabel>{t("education")}</SectionLabel>
              <ExperienceHeadline years={experienceYears} />
            </div>
            <div className="mt-4">
              <EducationList education={education} fallback={educationFallback} />
            </div>
          </Section>

          <Section hidden={skills.length === 0}>
            <SectionLabel>{t("skills")}</SectionLabel>
            <div className="mt-4">
              <SkillsList skills={skills} />
            </div>
          </Section>

          <Section hidden={applicationsWithAnswers.length === 0}>
            <SectionLabel
              meta={t("applicationCount", { count: applicationsWithAnswers.length })}
            >
              {t("applicationAnswers")}
            </SectionLabel>
            <div className="mt-4 divide-y divide-border/60">
              {applicationsWithAnswers.map((application) => (
                <div key={application.id} className="py-4 first:pt-0 last:pb-0">
                  <p className="text-sm font-medium text-foreground">
                    {application.jobTitle}
                  </p>
                  <dl className="mt-4 space-y-4">
                    {application.answers.map((answer) => (
                      <div key={answer.id} className="border-l border-border/70 pl-4">
                        <dt className="text-sm text-muted-foreground">
                          {answer.label}
                        </dt>
                        <dd className="mt-1 whitespace-pre-line text-sm leading-6 text-foreground/90">
                          {answer.answer}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
          </Section>
        </div>
      ) : null}
    </Card>
  );
}
