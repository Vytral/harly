import "server-only";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import { applications, candidates, db, jobs } from "@harly/db";

import {
  escapeHtml,
  interpolateTemplate,
  interpolateTemplateHtml,
  type TemplateValues,
} from "@/features/email-templates/interpolate";
import { sanitizeTemplateHtml } from "@/features/email-templates/template-html.server";
import { isSampleEmailAddress } from "@/features/sample-data/constants";
import { candidateScopeSql, jobScopeSql } from "@/features/search/scope";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { findBlockingSuppression } from "@/lib/email/suppression";

const VARIABLE = /\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}/g;

/** The variable keys a piece of text references, normalized like the interpolator does. */
function referencedVariables(text: string): string[] {
  return [...text.matchAll(VARIABLE)].map((match) => match[1]!.toLowerCase().replace(/[-.]/g, "_"));
}

export type BulkRecipient = {
  candidateId: string;
  applicationId: string | null;
  name: string;
  email: string;
  subject: string;
  bodyHtml: string;
  /** Plain-text preview of the body, for the composer. */
  bodyText: string;
};

export type BulkSkipped = {
  /** Sample-data candidates, which never receive email. */
  sample: number;
  /** Addresses on the suppression list (bounced, spam complaint, unsubscribed, blocked). */
  suppressed: number;
  /** A variable in the message has no value for this candidate (for example no job). */
  missingValue: number;
};

export type PreparedBulkEmail = {
  recipients: BulkRecipient[];
  skipped: BulkSkipped;
  /** Candidates outside the caller's scope or not found: neither emailed nor named. */
  unavailable: number;
};

/** Plain text the recruiter typed, as HTML: paragraphs and line breaks, nothing else. */
function plainTextToHtmlTemplate(text: string): string {
  return escapeHtml(text.trim())
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * Render a bulk email per candidate, exactly as it would be sent, and decide
 * who can receive it. Used by both the preview and the send, so what the
 * recruiter previews is what is queued.
 *
 * Candidates outside the actor's scope are dropped before anything else, so
 * they are neither emailed nor revealed. A candidate is skipped (not failed)
 * when they are sample data, are on the suppression list, or when a variable
 * the message uses has no value for them.
 */
export async function prepareBulkEmail(input: {
  workspaceId: string;
  actor: WorkspaceSearchActor;
  candidateIds: string[];
  subject: string;
  body: string;
  companyName: string;
  senderName: string;
}): Promise<PreparedBulkEmail> {
  const rows = await db
    .select({
      id: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      email: candidates.email,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, input.workspaceId),
        inArray(candidates.id, input.candidateIds),
        isNull(candidates.deletedAt),
        candidateScopeSql(input.actor, candidates.id),
      ),
    );

  // The latest application per candidate: its job fills {{job_title}} and its
  // id routes the candidate's reply back to the right thread.
  const applicationRows = rows.length
    ? await db
        .select({
          applicationId: applications.id,
          candidateId: applications.candidateId,
          jobTitle: jobs.title,
        })
        .from(applications)
        .innerJoin(
          jobs,
          and(
            eq(jobs.workspaceId, input.workspaceId),
            eq(jobs.id, applications.jobId),
            isNull(jobs.deletedAt),
            jobScopeSql(input.actor),
          ),
        )
        .where(
          and(
            eq(applications.workspaceId, input.workspaceId),
            inArray(applications.candidateId, rows.map((row) => row.id)),
          ),
        )
        .orderBy(desc(applications.appliedAt))
    : [];
  const latestByCandidate = new Map<string, { applicationId: string; jobTitle: string }>();
  for (const row of applicationRows) {
    if (!latestByCandidate.has(row.candidateId)) {
      latestByCandidate.set(row.candidateId, { applicationId: row.applicationId, jobTitle: row.jobTitle });
    }
  }

  const used = new Set([...referencedVariables(input.subject), ...referencedVariables(input.body)]);
  const htmlTemplate = plainTextToHtmlTemplate(input.body);
  const skipped: BulkSkipped = { sample: 0, suppressed: 0, missingValue: 0 };
  const recipients: BulkRecipient[] = [];

  for (const candidate of rows) {
    if (isSampleEmailAddress(candidate.email)) {
      skipped.sample += 1;
      continue;
    }
    if (await findBlockingSuppression(input.workspaceId, [candidate.email], "bulk")) {
      skipped.suppressed += 1;
      continue;
    }
    const latest = latestByCandidate.get(candidate.id);
    const values: TemplateValues = {
      candidate_first_name: candidate.firstName,
      candidate_last_name: candidate.lastName,
      candidate_full_name: `${candidate.firstName} ${candidate.lastName}`.trim(),
      job_title: latest?.jobTitle ?? "",
      company_name: input.companyName,
      sender_name: input.senderName,
    };
    // A blank where a value belongs ("your application for  at Acme") must
    // never reach a candidate.
    if ([...used].some((key) => key in values && !values[key as keyof TemplateValues])) {
      skipped.missingValue += 1;
      continue;
    }
    const bodyHtml = sanitizeTemplateHtml(interpolateTemplateHtml(htmlTemplate, values));
    recipients.push({
      candidateId: candidate.id,
      applicationId: latest?.applicationId ?? null,
      name: values.candidate_full_name ?? "",
      email: candidate.email,
      subject: interpolateTemplate(input.subject, values),
      bodyHtml,
      bodyText: interpolateTemplate(input.body, values),
    });
  }

  return {
    recipients,
    skipped,
    unavailable: input.candidateIds.length - rows.length,
  };
}
