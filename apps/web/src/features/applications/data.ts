import "server-only";

import type { ApplicationAttribution } from "@/lib/application-attribution";
import {
  isSelfIdentificationEnabled, resolveNotices,
  readHiringComplianceSettings,
} from "@/features/compliance/config";
import { resolveSelfIdForm } from "@/features/compliance/self-id-form";

import { and, desc, eq , type SQL } from "drizzle-orm";
import { after } from "next/server";

import { db, jobs, organization, workspaceSettings } from "@harly/db";
import {
  normalizeJobApplicationConfig,
  type JobApplicationConfig,
} from "@/features/jobs/config";
import {
  createApplication,
  getApplicationConflictCode,
  type ApplicationChannel,
  type CreateApplicationFailureCode,
} from "@/features/applications/create-application";
import {
  DEFAULT_APPLICATION_CONSENT_TEXT,
  resolveApplicationConsentText,
} from "@/features/applications/consent";
import type { ApplicationFormValues } from "@/lib/validations/applications";
import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { createLogger } from "@/lib/logger";
import { keepAlive } from "@harly/db/background";

export type PublicApplicationResult =
  | { ok: true; applicationId: string; candidateId: string }
  | { ok: false; code: PublicApplicationFailureCode; message: string };

/**
 * English fallbacks for public application failures. `message` stays English
 * for the public REST API; the hosted apply form translates by `code`.
 */
export const PUBLIC_APPLICATION_FAILURE_MESSAGES = {
  jobUnavailable: "Job not available.",
  resumeRequired: "Resume is required.",
  resumeInvalid: "Resume upload is invalid.",
  consentRequired:
    "You must agree to the privacy policy to submit your application.",
  duplicateApplication: "You've already applied to this job",
  alreadyApplied: "You've already applied to this job.",
  candidateBeingCreated:
    "A candidate with this email is being created. Please try again.",
  notAccepting: "This job is not accepting applications yet.",
} as const;

export type PublicApplicationFailureCode =
  keyof typeof PUBLIC_APPLICATION_FAILURE_MESSAGES;

function publicApplicationFailure(
  code: PublicApplicationFailureCode,
): PublicApplicationResult {
  return {
    ok: false,
    code,
    message: PUBLIC_APPLICATION_FAILURE_MESSAGES[code],
  };
}

export { DEFAULT_APPLICATION_CONSENT_TEXT };

export type PublicApplicationConfig = JobApplicationConfig & {
  legalConfigured: boolean;
  consentText: string;
};

export { getApplicationConflictCode };

export async function getPublicJobApplicationContext(input: {
  jobSlug: string;
  workspaceSlug?: string;
  /** Career site or form locale: the Canada self-identification preset is shown in French for `fr`. */
  locale?: string;
}) {
  return readJobApplicationContext(
    and(
      eq(jobs.slug, input.jobSlug),
      input.workspaceSlug ? eq(organization.slug, input.workspaceSlug) : undefined,
    ),
    input.locale,
  );
}

/** The same, for a job a signed-in candidate opens in their own workspace's portal. */
export async function getPortalJobApplicationContext(input: {
  jobId: string;
  workspaceId: string;
  locale?: string;
}) {
  return readJobApplicationContext(
    and(eq(jobs.id, input.jobId), eq(jobs.workspaceId, input.workspaceId)),
    input.locale,
  );
}

async function readJobApplicationContext(which: SQL | undefined, locale: string | undefined) {
  const [row] = await db
    .select({
      id: jobs.id,
      slug: jobs.slug,
      country: jobs.jobLocationCountry,
      workspaceId: jobs.workspaceId,
      workspaceSlug: organization.slug,
      workspaceName: organization.name,
      legalPages: workspaceSettings.legalPages,
      keywords: jobs.keywords,
      applicationConfig: jobs.applicationConfig,
      legalConfigured: workspaceSettings.legalConfigured,
      consentText: workspaceSettings.consentCheckboxText,
      careerConfig: workspaceSettings.careerPageConfig,
    })
    .from(jobs)
    .innerJoin(organization, eq(organization.id, jobs.workspaceId))
    .leftJoin(
      workspaceSettings,
      eq(workspaceSettings.organizationId, jobs.workspaceId),
    )
    .where(and(publicJobVisibilityConditions(), which))
    .orderBy(desc(jobs.publishedAt), desc(jobs.createdAt))
    .limit(1);

  if (!row) {
    return null;
  }

  const normalizedApplicationConfig = normalizeJobApplicationConfig(
    row.applicationConfig,
  );

  const compliance = readHiringComplianceSettings(row.careerConfig);
  return {
    id: row.id,
    slug: row.slug,
    country: row.country,
    workspaceId: row.workspaceId,
    workspaceSlug: row.workspaceSlug,
    workspaceName: row.workspaceName,
    consentCheckboxText: row.consentText,
    legalPages: row.legalPages as Record<string, string> | null,
    notices: resolveNotices(compliance, normalizedApplicationConfig.compliance, "form"),
    /** The self-identification questions this job asks, or null. */
    selfIdForm: isSelfIdentificationEnabled(compliance, normalizedApplicationConfig.compliance)
      ? resolveSelfIdForm(compliance.selfIdentification, locale)
      : null,
    keywords: Array.isArray(row.keywords) ? (row.keywords as string[]) : [],
    applicationConfig: {
      ...normalizedApplicationConfig,
      legalConfigured: row.legalConfigured === true,
      consentText: resolveApplicationConsentText({
        legalConfigured: row.legalConfigured,
        consentCheckboxText: row.consentText,
      }),
    } satisfies PublicApplicationConfig,
  };
}

/**
 * Create an application from a public form or the public API. Resolves the job
 * from its public link, then hands over to the shared `createApplication`
 * service, which also delivers the received emails and schedules the follow-up
 * jobs.
 */
export async function createPublicApplication(
  input: { jobSlug: string; workspaceSlug?: string },
  values: ApplicationFormValues,
  options: {
    channel?: Extract<ApplicationChannel, "public_form" | "public_api">;
    /** The checkbox, when the workspace has legal pages, and where it was given from. */
    consent?: {
      given: boolean;
      ipAddress: string | null;
      userAgent: string | null;
    } | null;
    /** The candidate's language: page locale or Accept-Language. */
    locale?: string | null;
    /** Where the candidate came from; sets `applications.source` when known. */
    source?: string | null;
    attribution?: ApplicationAttribution | null;
  } = {},
): Promise<PublicApplicationResult> {
  const [job] = await db
    .select({ id: jobs.id, workspaceId: jobs.workspaceId })
    .from(jobs)
    .innerJoin(organization, eq(organization.id, jobs.workspaceId))
    .where(
      and(
        eq(jobs.slug, input.jobSlug),
        publicJobVisibilityConditions(),
        input.workspaceSlug
          ? eq(organization.slug, input.workspaceSlug)
          : undefined,
      ),
    )
    .orderBy(desc(jobs.publishedAt), desc(jobs.createdAt))
    .limit(1);
  if (!job) return publicApplicationFailure("jobUnavailable");

  const outcome = await createApplication({
    workspaceId: job.workspaceId,
    jobId: job.id,
    channel: options.channel ?? "public_form",
    ...(options.source ? { source: options.source } : {}),
    attribution: options.attribution ?? null,
    candidate: { kind: "profile", values },
    submission: {
      coverLetter: values.coverLetter ?? null,
      questionAnswers: values.questionAnswers,
      resume: values.resumeKey
        ? {
            key: values.resumeKey,
            fileName: values.resumeFileName,
            fileType: values.resumeFileType,
            fileSize: values.resumeFileSize,
          }
        : null,
      consent: options.consent ?? undefined,
    },
    locale: options.locale,
  });
  if (!outcome.ok) {
    // The visitor is told nothing; the owner of the address is.
    if (outcome.code === "alreadyApplied") {
      noticeAfterResponse({ workspaceId: job.workspaceId, jobId: job.id, email: values.email });
    }
    return publicApplicationFailure(publicFailureCode(outcome.code));
  }
  return {
    ok: true,
    applicationId: outcome.application.id,
    candidateId: outcome.candidate.id,
  };
}

function noticeAfterResponse(input: { workspaceId: string; jobId: string; email: string }) {
  const work = () =>
    import("@/features/candidate-links/notices")
      .then(({ sendAlreadyAppliedNotice }) => sendAlreadyAppliedNotice(input))
      .catch((error) =>
        createLogger("applications").error({ error }, "repeated application notice failed"),
      );
  try {
    after(work);
  } catch {
    // No request scope (a script or a test): run it detached.
    keepAlive(work(), "application notice");
  }
}

/**
 * The public surfaces tell a visitor only what they can act on. A closed or
 * unknown job reads the same, and a duplicate or an email that cannot be used
 * reads as "already applied" without saying whose email it is.
 */
function publicFailureCode(
  code: CreateApplicationFailureCode,
): PublicApplicationFailureCode {
  switch (code) {
    case "jobNotFound":
    case "jobNotOpen":
      return "jobUnavailable";
    case "candidateNotFound":
    case "alreadyApplied":
      return "alreadyApplied";
    case "candidateBeingCreated":
      return "candidateBeingCreated";
    case "notAccepting":
      return "notAccepting";
    case "resumeRequired":
      return "resumeRequired";
    case "resumeInvalid":
      return "resumeInvalid";
    case "consentRequired":
      return "consentRequired";
  }
}
