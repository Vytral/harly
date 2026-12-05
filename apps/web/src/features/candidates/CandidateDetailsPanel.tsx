"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { Route } from "next";
import {
  Briefcase,
  Building,
  Calendar,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Layers,
  Mail,
  Megaphone,
  MessageSquareText,
  MousePointerClick,
  Phone,
  Sparkles,
  Upload,
  UserPlus,
  Users,
} from "lucide-react";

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
import { ApplicationStatusBadge } from "@/components/ui/StatusBadge";
import { useStageLabel } from "@/features/pipeline/use-labels";
import { useEnumLabels } from "@/lib/enum-labels";
import {
  RejectionReasonTag,
  type ApplicationRejectionSummary,
} from "@/features/rejection-reasons/RejectionReasonTag";
import { Card } from "@/components/ui/card";
import { InfoRow, InfoRows } from "@/components/ui/info-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ShortDate } from "@/lib/date-hydration";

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

const APPLICATION_SOURCE_ICON: Record<string, typeof Briefcase> = {
  public_form: Briefcase,
  csv_import: FileSpreadsheet,
  referral: Users,
  linkedin: Briefcase,
  career_page: Globe,
  agency: Building,
  direct_apply: MousePointerClick,
  internal: UserPlus,
  email: Mail,
  event: Megaphone,
  manual: Upload,
};

function SectionLabel({
  children,
  meta,
}: {
  children: React.ReactNode;
  meta?: React.ReactNode;
}) {
  return (
    <p className="flex items-baseline gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      <span>{children}</span>
      {meta ? (
        <span className="font-medium normal-case tracking-normal text-muted-foreground">
          {meta}
        </span>
      ) : null}
    </p>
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
    <p className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground/90">
      <Sparkles className="size-3.5 text-muted-foreground" />
      {t("yearsExperience", { count: years })}
    </p>
  );
}

function ApplicationMetaItem({
  icon: Icon,
  children,
}: {
  icon: typeof Calendar;
  children: React.ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Icon className="size-3 shrink-0" />
      {children}
    </span>
  );
}


function ApplicationDisclosure({
  application,
}: {
  application: Application;
}) {
  const t = useTranslations("candidates.detailsPanel");
  const stageLabel = useStageLabel();
  const labels = useEnumLabels();
  const [open, setOpen] = useState(false);
  const hasAnswers = application.answers.length > 0;
  const sourceKey = application.source?.trim().toLowerCase().replace(/[\s-]+/g, "_") ?? "";
  const SourceIcon = application.source
    ? (APPLICATION_SOURCE_ICON[sourceKey] ?? Megaphone)
    : null;

  return (
    <div className="group/app space-y-0 py-4 first:pt-0 last:pb-0">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-hairline bg-pure-snow text-near-ink">
            <Briefcase className="size-3.5" />
          </span>
          <h3 className="truncate text-sm font-medium text-foreground">
            {application.jobTitle}
          </h3>
          <ApplicationStatusBadge status={application.status as never} />
          <RejectionReasonTag
            rejection={application.rejection}
            showStatus={false}
            className="truncate"
          />
        </div>
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <Link href={`/dashboard/pipeline?job=${application.jobId}` as Route}>
            <ExternalLink className="size-3.5" />
            {t("pipeline")}
          </Link>
        </Button>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 pl-[2.4rem]">
        {application.currentStageName ? (
          <ApplicationMetaItem icon={Layers}>
            {stageLabel(application.currentStageName)}
          </ApplicationMetaItem>
        ) : null}
        <ApplicationMetaItem icon={Calendar}>
          <ShortDate value={application.appliedAt} />
        </ApplicationMetaItem>
        {SourceIcon && application.source ? (
          <ApplicationMetaItem icon={SourceIcon}>
            {labels.applicationSource(application.source)}
          </ApplicationMetaItem>
        ) : null}
        {hasAnswers ? (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="inline-flex items-center gap-1 rounded text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
          >
            <MessageSquareText className="size-3 shrink-0" />
            {t("answerCount", { count: application.answers.length })}
            {open ? (
              <ChevronUp className="size-3 shrink-0" />
            ) : (
              <ChevronDown className="size-3 shrink-0" />
            )}
          </button>
        ) : null}
      </div>

      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out"
        style={{ gridTemplateRows: open && hasAnswers ? "1fr" : "0fr" }}
        aria-hidden={!open}
      >
        <div className="overflow-hidden">
          <dl className="mt-3 space-y-3 rounded-[var(--radius-inner)] bg-card-inset p-4">
            {application.answers.map((answer) => (
              <div key={answer.id} className="space-y-1">
                <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {answer.label}
                </dt>
                <dd className="whitespace-pre-line text-sm leading-6 text-foreground/90">
                  {answer.answer}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </div>
  );
}

export type CandidateDetailsPanelProps = {
  candidateId: string;
  workspaceId: string;
  files: CandidateFileItem[];
  applications: Application[];
  email: string;
  phone: string | null;
  address: string | null;
  linkedinUrl: string | null;
  githubUrl: string | null;
  websiteUrl: string | null;
  summary: string | null;
  educationEntries: CandidateEducationEntry[];
  experienceEntries: CandidateExperienceEntry[];
};

export function CandidateDetailsPanel({
  candidateId,
  workspaceId,
  files,
  applications,
  email,
  phone,
  address,
  linkedinUrl,
  githubUrl,
  websiteUrl,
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
  const hasContactDetails = Boolean(
    email || phone || address || linkedinUrl || githubUrl || websiteUrl,
  );

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-card-inset/60"
        aria-expanded={open}
      >
        <span className="text-[15px] font-semibold tracking-[-0.01em]">{t("profile")}</span>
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

          <Section hidden={!hasContactDetails}>
            <SectionLabel>{t("contactDetails")}</SectionLabel>
            <InfoRows className="mt-4">
              <InfoRow
                label={t("email")}
                value={
                  <a
                    href={`mailto:${email}`}
                    className="inline-flex items-center gap-2 text-near-ink transition-colors hover:underline"
                  >
                    <Mail className="size-3.5 shrink-0 text-soft-ink" />
                    {email}
                  </a>
                }
              />
              {phone ? (
                <InfoRow
                  label={t("phone")}
                  value={
                    <a
                      href={`tel:${phone}`}
                      className="inline-flex items-center gap-2 text-near-ink transition-colors hover:underline"
                    >
                      <Phone className="size-3.5 shrink-0 text-soft-ink" />
                      {phone}
                    </a>
                  }
                />
              ) : null}
              {address ? (
                <InfoRow
                  label={t("address")}
                  value={
                    <a
                      href={`https://maps.google.com/?q=${encodeURIComponent(address)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 text-near-ink transition-colors hover:underline"
                    >
                      <Globe className="size-3.5 shrink-0 text-soft-ink" />
                      {address}
                    </a>
                  }
                />
              ) : null}
              {linkedinUrl ? (
                <InfoRow
                  label="LinkedIn"
                  value={
                    <a
                      href={linkedinUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 text-near-ink transition-colors hover:underline"
                    >
                      <ExternalLink className="size-3.5 shrink-0 text-soft-ink" />
                      {linkedinUrl}
                    </a>
                  }
                />
              ) : null}
              {githubUrl ? (
                <InfoRow
                  label="GitHub"
                  value={
                    <a
                      href={githubUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 text-near-ink transition-colors hover:underline"
                    >
                      <ExternalLink className="size-3.5 shrink-0 text-soft-ink" />
                      {githubUrl}
                    </a>
                  }
                />
              ) : null}
              {websiteUrl ? (
                <InfoRow
                  label={t("website")}
                  value={
                    <a
                      href={websiteUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 text-near-ink transition-colors hover:underline"
                    >
                      <ExternalLink className="size-3.5 shrink-0 text-soft-ink" />
                      {websiteUrl}
                    </a>
                  }
                />
              ) : null}
            </InfoRows>
          </Section>

          {applications.length > 0 ? (
            <section className="px-5 py-5">
              <SectionLabel meta={t("applicationCount", { count: applications.length })}>
                {t("applications")}
              </SectionLabel>
              <div className="mt-4 divide-y divide-border/60">
                {applications.map((application) => (
                  <ApplicationDisclosure key={application.id} application={application} />
                ))}
              </div>
            </section>
          ) : null}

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
