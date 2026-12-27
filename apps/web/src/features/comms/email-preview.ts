import "server-only";

import { createElement } from "react";

import type { EmailLocale } from "@harly/config/email-locale";
import {
  CandidateStageUpdate,
  candidateStageUpdateSubject,
  CustomTemplateEmail,
  renderEmailHtml,
} from "@harly/emails";

import { renderActiveEmailTemplate } from "@/features/email-templates/data";
import { stageLabel } from "@/features/pipeline/stage-label";
import { translatorFor } from "@/i18n/translator";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

export type CandidateEmailPreview = {
  subject: string;
  html: string;
  /** The workspace's own "stage change" template wrote it. */
  custom: boolean;
  /** The team name used when none is set, in the candidate's language. */
  defaultSenderName: string;
};

/**
 * The stage update a candidate would receive in this language, built as delivery
 * builds it, about an invented person and job. No candidate record is read.
 */
export async function previewCandidateStageEmail(input: {
  workspaceId: string;
  workspaceName: string;
  locale: EmailLocale;
}): Promise<CandidateEmailPreview> {
  const { locale, workspaceName } = input;
  const sample = translatorFor(locale, "features.comms.candidateEmails.sample");
  const jobTitle = sample("jobTitle");
  const stageName = stageLabel("Interview", translatorFor(locale, "labels.pipeline.stages"));
  const portalUrl = `${getHarlyPublicOrigin()}/portal/applications/sample`;
  const [custom, branding] = await Promise.all([
    renderActiveEmailTemplate(
      input.workspaceId,
      "stage_change",
      {
        candidate_first_name: "Alex",
        candidate_last_name: "Example",
        candidate_full_name: "Alex Example",
        job_title: jobTitle,
        stage_name: stageName,
        company_name: workspaceName,
        portal_link: portalUrl,
        sender_name: "Sam Example",
      },
      locale,
    ),
    getWorkspaceEmailBranding(input.workspaceId),
  ]);
  const brand = {
    companyName: workspaceName,
    companyLogoUrl: branding.logoUrl ?? undefined,
    hideBranding: branding.hideBranding,
    accentColor: branding.primaryColor ?? undefined,
    socialLinks: branding.socialLinks,
  };
  return {
    subject: custom?.subject ?? candidateStageUpdateSubject({ jobTitle, stageName, locale }),
    html: await renderEmailHtml(
      custom
        ? createElement(CustomTemplateEmail, { ...brand, bodyHtml: custom.bodyHtml, locale })
        : createElement(CandidateStageUpdate, {
            ...brand,
            candidateName: "Alex",
            jobTitle,
            stageName,
            portalUrl,
            locale,
          }),
    ),
    custom: custom !== null,
    defaultSenderName: translatorFor(locale, "server.comms")("senderName"),
  };
}
