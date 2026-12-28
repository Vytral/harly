import "server-only";

import type { ApplicationAttribution } from "@/lib/application-attribution";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { after } from "next/server";

import {
  activityEvents,
  applicationAnswers,
  applicationQuestions,
  applications,
  applicationStageHistory,
  candidateDeletionJobs,
  candidateFiles,
  candidates,
  consentRecords,
  db,
  jobs,
  organization,
  user as authUsers,
  workspaceSettings,
  type Application,
  type Candidate,
  type CandidateEducationEntry,
  type CandidateExperienceEntry,
} from "@harly/db";
import { decide } from "@/features/comms/decide";
import { normalizeEmailLocale, type EmailLocale } from "@harly/config/email-locale";

import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";
import { isJobOpenForApplications } from "@/features/jobs/visibility";
import { normalizeJobApplicationConfig } from "@/features/jobs/config";
import { lockApplicationPipelineOrder } from "@/features/applications/pipeline-order";
import { resolveEntryStage } from "@/features/pipeline/stage-resolver";
import { rewriteSearchText } from "@/features/search/search-text";
import {
  verifyResumeUpload,
  type VerifiedResumeUpload,
} from "@/features/applications/resume-upload";
import { buildQuestionAnswerRows } from "@/features/applications/questions";
import { resolveApplicationConsentText } from "@/features/applications/consent";
import { sendApplicationReceivedEmails } from "@/features/applications/notifications";
import { runApplicationIntakeJobs } from "@/features/applications/intake-jobs";
import { buildApplicationEventPayload } from "@/features/applications/application-events";
import {
  runHooksAfterCommit,
  runHooksInTransaction,
} from "@/features/applications/hooks/run";
import type { ApplicationCreatedContext } from "@/features/applications/hooks/types";
import { createLogger } from "@/lib/logger";
import type { ApplicationFormValues } from "@/lib/validations/applications";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
  type PersistedDomainEvent,
} from "@/server/events/emit";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import { resolveDefaultApplicationOwner } from "./default-owner";
import { keepAlive } from "@harly/db/background";

/**
 * The one way an application comes into existence. The hosted form, the public
 * API, the candidate portal, the REST API, MCP, the talent pool, CSV import and
 * the "add candidate" drawer all call this, so every path applies the same
 * rules: the job must be open, the entry stage comes from the stage `kind`, a
 * candidate cannot have two live applications to one job, the answers keep the
 * question wording the candidate saw, consent is recorded, one canonical
 * `application.created` event is emitted, and the same follow-up work (resume
 * parse, duplicate check, auto-score) is scheduled.
 *
 * What differs between paths is explicit, in `APPLICATION_CHANNELS`. What other
 * features do on a new application lives in `features/applications/hooks`.
 */

const log = createLogger("create-application");

export type ApplicationChannel =
  | "public_form"
  | "public_api"
  | "portal"
  | "api"
  | "mcp"
  | "pool"
  | "csv_import"
  | "manual";

type ChannelPolicy = {
  /** Default value of `applications.source`. */
  source: string;
  /**
   * The candidate submitted this themselves: they get the "application
   * received" email, the hiring team gets the "new application" email, and
   * their consent to the privacy notice is recorded.
   */
  selfServe: boolean;
  /**
   * What a trashed profile with the same email means. An anonymous applicant
   * must never revive or overwrite it (it may be waiting for an erasure job, and
   * knowing an email is not proof of owning the profile), so self-service
   * channels start a fresh profile. Recruiter-side channels refuse instead of
   * silently creating a duplicate.
   */
  trashedProfile: "refuse" | "start_fresh";
  /**
   * Parse the resume, look for duplicates and auto-score once stored. Off for
   * bulk imports, which would otherwise start one scoring job per row.
   */
  followUps: boolean;
};

export const APPLICATION_CHANNELS: Record<ApplicationChannel, ChannelPolicy> = {
  public_form: { source: "public_form", selfServe: true, trashedProfile: "start_fresh", followUps: true },
  public_api: { source: "public_form", selfServe: true, trashedProfile: "start_fresh", followUps: true },
  portal: { source: "portal", selfServe: true, trashedProfile: "refuse", followUps: true },
  api: { source: "api", selfServe: false, trashedProfile: "refuse", followUps: true },
  mcp: { source: "sourced", selfServe: false, trashedProfile: "refuse", followUps: true },
  pool: { source: "sourced", selfServe: false, trashedProfile: "refuse", followUps: true },
  csv_import: { source: "csv_import", selfServe: false, trashedProfile: "refuse", followUps: false },
  manual: { source: "manual", selfServe: false, trashedProfile: "refuse", followUps: true },
};

export type CreateApplicationFailureCode =
  | "jobNotFound"
  | "jobNotOpen"
  | "notAccepting"
  | "candidateNotFound"
  | "alreadyApplied"
  | "candidateBeingCreated"
  | "resumeRequired"
  | "resumeInvalid"
  | "consentRequired";

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What a submitted form adds on top of the candidate's profile. */
export type ApplicationSubmission = {
  coverLetter?: string | null;
  /** Answers by question id, as the candidate gave them. */
  questionAnswers?: Record<string, string>;
  resume?: {
    key: string;
    fileName?: string;
    fileType?: string;
    fileSize?: number;
  } | null;
  /** The resume is already one of the candidate's files: do not add it again. */
  resumeOnFile?: boolean;
  /** `given` is the ticked checkbox (needed when the workspace has legal pages). */
  consent?: {
    given: boolean;
    ipAddress: string | null;
    userAgent: string | null;
  };
};

export type CreateApplicationInput = {
  workspaceId: string;
  jobId: string;
  channel: ApplicationChannel;
  /** Overrides the channel's default `applications.source`. */
  source?: string;
  /** Tracking parameters and referrer the candidate arrived with (public form). */
  attribution?: ApplicationAttribution | null;
  candidate:
    | {
        kind: "existing";
        candidateId: string;
        /** What a signed-in candidate sent in the form, for this application. */
        form?: { values: ApplicationFormValues; saveToProfile: boolean };
      }
    | { kind: "profile"; values: ApplicationFormValues };
  /** The person acting for the candidate (recruiter, API key owner); null when self-serve. */
  actorUserId?: string | null;
  submission?: ApplicationSubmission;
  /** The candidate's language (page locale or Accept-Language), for their first email. */
  locale?: string | null;
  /**
   * A historical import: no `application.created` event or webhook, so nothing
   * treats the person as a new applicant.
   */
  silent?: boolean;
};

/** Who and what the "application received" emails are about. */
export type ApplicationReceivedEmail = {
  candidateId: string;
  candidateEmail: string;
  candidateFirstName: string;
  candidateName: string;
  jobTitle: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  portalEnabled: boolean;
  applicationId: string;
  ownerEmails: string[];
  ownerRecipients: Array<{
    email: string;
    preferredEmailLocale: string | null;
    userId?: string;
    /** Default `now`. */
    mode?: "now" | "batch" | "digest";
  }>;
};

/** What to run once the creating transaction has committed. */
export type ApplicationCreatedEffects = {
  /** Realtime + webhook delivery, received emails, resume parse / duplicate check / auto-score. */
  run: () => Promise<void>;
};

export type CreateApplicationOutcome =
  | { ok: false; code: CreateApplicationFailureCode }
  | {
      ok: true;
      application: Application;
      candidate: Candidate;
      email: ApplicationReceivedEmail;
      effects: ApplicationCreatedEffects;
    };

/** Map known uniqueness races to a stable failure code, or null. */
export function getApplicationConflictCode(
  error: unknown,
): Extract<CreateApplicationFailureCode, "alreadyApplied" | "candidateBeingCreated"> | null {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  let current: unknown = error;

  while (current && !seen.has(current)) {
    seen.add(current);
    if (typeof current !== "object") break;
    const value = current as {
      code?: unknown;
      constraint?: unknown;
      detail?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (typeof value.code === "string") parts.push(value.code);
    if (typeof value.constraint === "string") parts.push(value.constraint);
    if (typeof value.detail === "string") parts.push(value.detail);
    if (typeof value.message === "string") parts.push(value.message);
    current = value.cause;
  }

  const description = parts.join(" ").toLowerCase();
  if (
    parts.includes("23505") &&
    (description.includes("applications_workspace_candidate_job_idx") ||
      (description.includes("applications") &&
        description.includes("candidate") &&
        description.includes("job")))
  ) {
    return "alreadyApplied";
  }
  if (
    parts.includes("23505") &&
    description.includes("candidates_workspace_email_idx")
  ) {
    return "candidateBeingCreated";
  }
  return null;
}

function normalizeEducationEntries(
  entries: ApplicationFormValues["educationEntries"],
): CandidateEducationEntry[] {
  return entries.map((entry) => ({
    id: entry.id,
    school: entry.school,
    degree: entry.degree ?? null,
    field: entry.field ?? null,
    startDate: entry.startDate ?? null,
    endDate: entry.endDate ?? null,
    description: entry.description ?? null,
  }));
}

function normalizeExperienceEntries(
  entries: ApplicationFormValues["experienceEntries"],
): CandidateExperienceEntry[] {
  return entries.map((entry) => ({
    id: entry.id,
    company: entry.company,
    title: entry.title,
    startDate: entry.startDate ?? null,
    endDate: entry.current ? null : (entry.endDate ?? null),
    current: entry.current ?? null,
    location: entry.location ?? null,
    description: entry.description ?? null,
  }));
}

/** Run work after the response when there is a request, else right away. */
function runAfterResponse(work: () => Promise<void>) {
  const guarded = () =>
    work().catch((error) => log.error({ error }, "application follow-up failed"));
  try {
    after(guarded);
  } catch {
    // No request scope (a script or a test): run it detached.
    keepAlive(guarded(), "application follow-up");
  }
}

/**
 * Create an application. Opens its own transaction, then delivers the
 * after-commit effects (events, webhook, emails, follow-up jobs).
 */
export async function createApplication(
  input: CreateApplicationInput,
): Promise<CreateApplicationOutcome> {
  const prepared = await prepareResume(input);
  if (!prepared.ok) return prepared;

  let outcome: CreateApplicationOutcome;
  try {
    outcome = await db.transaction((tx) =>
      createApplicationInTx(tx, input, prepared.resume),
    );
  } catch (error) {
    const conflict = getApplicationConflictCode(error);
    if (conflict) return { ok: false, code: conflict };
    throw error;
  }
  if (outcome.ok) await outcome.effects.run();
  return outcome;
}

/**
 * Check the uploaded resume before any transaction opens: verification reads
 * the stored file, which must never hold a database transaction open.
 */
export async function prepareResume(
  input: Pick<CreateApplicationInput, "workspaceId" | "submission">,
): Promise<
  | { ok: true; resume: VerifiedResumeUpload | null }
  | { ok: false; code: "resumeInvalid" }
> {
  const resume = input.submission?.resume;
  if (!resume) return { ok: true, resume: null };
  const verified = await verifyResumeUpload({
    workspaceId: input.workspaceId,
    key: resume.key,
    fileName: resume.fileName,
    fileType: resume.fileType,
    fileSize: resume.fileSize,
  });
  return verified ? { ok: true, resume: verified } : { ok: false, code: "resumeInvalid" };
}

/**
 * The transactional core. Callers that already hold a transaction (CSV import)
 * use this and run `outcome.effects.run()` after their commit.
 */
export async function createApplicationInTx(
  tx: Tx,
  input: CreateApplicationInput,
  verifiedResume: VerifiedResumeUpload | null = null,
): Promise<CreateApplicationOutcome> {
  const { workspaceId, jobId } = input;
  const policy = APPLICATION_CHANNELS[input.channel];
  const now = new Date();

  // KEY SHARE conflicts with the FOR UPDATE that status changes and stage
  // changes take, so a job closing (or a stage being retyped) and an
  // application arriving are ordered, never interleaved.
  const [job] = await tx
    .select({
      id: jobs.id,
      title: jobs.title,
      status: jobs.status,
      publishedAt: jobs.publishedAt,
      validThrough: jobs.validThrough,
      applicationConfig: jobs.applicationConfig,
    })
    .from(jobs)
    .where(
      and(
        eq(jobs.id, jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .for("key share")
    .limit(1);
  if (!job) return { ok: false, code: "jobNotFound" };
  // Drafts, closed and expired jobs accept no applications on any path.
  if (!isJobOpenForApplications(job, now)) return { ok: false, code: "jobNotOpen" };

  const config = normalizeJobApplicationConfig(job.applicationConfig);
  const submission = input.submission;
  if (
    submission &&
    config.sections.profile.resume.visibility === "required" &&
    !verifiedResume
  ) {
    return { ok: false, code: "resumeRequired" };
  }

  const [workspace] = await tx
    .select({
      name: organization.name,
      slug: organization.slug,
      portalEnabled: workspaceSettings.candidatePortalEnabled,
      legalConfigured: workspaceSettings.legalConfigured,
      consentText: workspaceSettings.consentCheckboxText,
    })
    .from(organization)
    .leftJoin(
      workspaceSettings,
      eq(workspaceSettings.organizationId, organization.id),
    )
    .where(eq(organization.id, workspaceId))
    .limit(1);
  if (!workspace) throw new Error("Workspace could not be resolved.");

  // With legal pages configured the candidate must tick the box. Without them
  // the default notice is shown and applying counts as agreeing to it.
  if (
    policy.selfServe &&
    workspace.legalConfigured &&
    !submission?.consent?.given
  ) {
    return { ok: false, code: "consentRequired" };
  }

  const resolved = await resolveApplicationCandidate(tx, {
    workspaceId,
    jobId: job.id,
    candidate: input.candidate,
    locale: input.locale,
    trashedProfile: policy.trashedProfile,
  });
  if (!resolved.ok) return resolved;
  const { candidate } = resolved;

  const duplicate = await findLiveApplicationId(tx, {
    workspaceId,
    candidateId: candidate.id,
    jobId: job.id,
  });
  if (duplicate) return { ok: false, code: "alreadyApplied" };

  // To the candidate, an application whose rejection still waits for its email
  // is live. Accepting a second one would tell them it is not.
  if (policy.selfServe) {
    const rejected = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.candidateId, candidate.id),
          eq(applications.jobId, job.id),
          eq(applications.status, "rejected"),
        ),
      );
    const pending = await pendingRejectionNotices(workspaceId, rejected.map((row) => row.id));
    if (pending.size > 0) return { ok: false, code: "alreadyApplied" };
  }

  const firstStage = await resolveEntryStage(tx, { workspaceId, jobId: job.id });
  if (!firstStage) return { ok: false, code: "notAccepting" };

  const pipelineOrder = await lockNextPipelineOrder(tx, workspaceId, firstStage.id);

  const form = input.candidate.kind === "existing" ? input.candidate.form : undefined;
  const values = input.candidate.kind === "profile" ? input.candidate.values : (form?.values ?? null);
  // A section the job does not ask for keeps what the profile has.
  const educationEntries = values && (!form || config.sections.profile.education.visibility !== "disabled")
    ? normalizeEducationEntries(values.educationEntries)
    : (candidate.educationEntries ?? []);
  const experienceEntries = values && (!form || config.sections.profile.experience.visibility !== "disabled")
    ? normalizeExperienceEntries(values.experienceEntries)
    : (candidate.experienceEntries ?? []);
  if (form) await writeBackToProfile(tx, candidate, form, config);
  const coverLetter = submission?.coverLetter ?? values?.coverLetter ?? null;
  const source = input.source ?? policy.source;

  const ownerId = await resolveDefaultApplicationOwner(tx, {
    workspaceId,
    jobId: job.id,
    channel: input.channel,
    actorUserId: input.actorUserId,
  });

  const [application] = await tx
    .insert(applications)
    .values({
      workspaceId,
      candidateId: candidate.id,
      jobId: job.id,
      ownerId,
      currentStageId: firstStage.id,
      pipelineOrder,
      source,
      status: "active",
      appliedAt: now,
      coverLetter,
      snapshot: {
        firstName: form?.values.firstName ?? candidate.firstName,
        lastName: form?.values.lastName ?? candidate.lastName,
        email: candidate.email,
        phone: values?.phone ?? candidate.phone ?? null,
        address: values ? (values.address ?? values.location ?? null) : (candidate.address ?? null),
        photoUrl: values?.photoUrl ?? candidate.avatarUrl ?? null,
        headline: values?.headline ?? candidate.headline ?? null,
        linkedinUrl: values?.linkedinUrl ?? candidate.linkedinUrl ?? null,
        githubUrl: values?.githubUrl ?? candidate.githubUrl ?? null,
        websiteUrl: values?.websiteUrl ?? candidate.websiteUrl ?? null,
        coverLetter,
        educationEntries,
        experienceEntries,
        resumeUrl: verifiedResume?.fileUrl ?? null,
        resumeFileName: verifiedResume?.fileName ?? null,
        resumeFileType: verifiedResume?.fileType ?? null,
        resumeFileSize: verifiedResume?.fileSize ?? null,
        ...(input.attribution ? { attribution: input.attribution } : {}),
      },
    })
    .returning();
  if (!application) throw new Error("Application could not be created.");

  if (verifiedResume && !submission?.resumeOnFile) {
    await tx.insert(candidateFiles).values({
      workspaceId,
      candidateId: candidate.id,
      fileName: verifiedResume.fileName,
      fileUrl: verifiedResume.fileUrl,
      fileType: verifiedResume.fileType,
      fileSize: verifiedResume.fileSize,
      uploadedById: input.actorUserId ?? null,
    });
  }

  await tx.insert(applicationStageHistory).values({
    workspaceId,
    applicationId: application.id,
    fromStageId: null,
    toStageId: firstStage.id,
    movedById: input.actorUserId ?? null,
  });

  if (submission?.questionAnswers) {
    await storeAnswers(tx, {
      workspaceId,
      jobId: job.id,
      applicationId: application.id,
      questions: config.questions,
      answers: submission.questionAnswers,
    });
  }

  const candidateName = `${candidate.firstName} ${candidate.lastName}`.trim();
  await tx.insert(activityEvents).values({
    workspaceId,
    actorId: input.actorUserId ?? null,
    entityType: "application",
    entityId: application.id,
    type: "application.created",
    // Answers live in application_answers; the activity entry only records
    // what is not stored anywhere else.
    metadata: {
      source,
      jobTitle: job.title,
      candidateName,
      resumeFileName: verifiedResume?.fileName ?? null,
      acceptedAgreements: config.questions
        .filter(
          (question) =>
            question.type === "consent" &&
            submission?.questionAnswers?.[question.id] === "agree",
        )
        .map((question) => ({
          questionId: question.id,
          title: question.label,
          text: question.description ?? "",
          acceptedLabel: question.agreeLabel ?? "I agree",
          declinedLabel: question.disagreeLabel ?? "I do not agree",
        })),
    },
  });

  // Proof of consent (GDPR Art. 7), for every candidate-submitted application.
  if (policy.selfServe) {
    await tx.insert(consentRecords).values({
      workspaceId,
      candidateId: candidate.id,
      applicationId: application.id,
      consentType: "data_processing",
      consentText: resolveApplicationConsentText({
        legalConfigured: workspace.legalConfigured,
        consentCheckboxText: workspace.consentText,
      }),
      granted: true,
      ipAddress: submission?.consent?.ipAddress ?? null,
      userAgent: submission?.consent?.userAgent ?? null,
    });
  }

  const recipients = policy.selfServe
    ? await loadHiringTeamRecipients(tx, workspaceId, application.id)
    : [];

  // One canonical payload for every channel and every consumer (webhooks,
  // automations, the inbox).
  const payload = buildApplicationEventPayload(application, {
    candidate: { id: candidate.id, email: candidate.email, name: candidateName },
    job: { id: job.id, title: job.title },
    source,
  });
  const domainEvent = input.silent ? null : await persistDomainEvent(tx, {
    name: "application.created",
    workspaceId,
    actorId: input.actorUserId ?? undefined,
    aggregateType: "application",
    aggregateId: application.id,
    payload,
  });

  const email: ApplicationReceivedEmail = {
    candidateId: candidate.id,
    candidateEmail: candidate.email,
    candidateFirstName: candidate.firstName,
    candidateName,
    jobTitle: job.title,
    workspaceId,
    workspaceName: workspace.name,
    workspaceSlug: workspace.slug,
    portalEnabled: workspace.portalEnabled === true,
    applicationId: application.id,
    ownerEmails: recipients.map((recipient) => recipient.email),
    ownerRecipients: recipients,
  };

  const created: ApplicationCreatedContext = {
    workspaceId,
    application,
    candidate,
    job: { id: job.id, title: job.title },
    channel: input.channel,
    source,
    selfServe: policy.selfServe,
    actorUserId: input.actorUserId ?? null,
    occurredAt: now,
    received: email,
  };
  await runHooksInTransaction("created", tx, created);

  return {
    ok: true,
    application,
    candidate,
    email,
    effects: {
      run: () =>
        deliverApplicationCreated({
          domainEvent,
          payload,
          followUps: policy.followUps,
          created,
        }),
    },
  };
}

async function deliverApplicationCreated(input: {
  domainEvent: PersistedDomainEvent | null;
  payload: Record<string, unknown>;
  followUps: boolean;
  created: ApplicationCreatedContext;
}) {
  const { received: email, actorUserId, selfServe } = input.created;
  if (input.domainEvent) {
    await publishPersistedDomainEvents([input.domainEvent]);
    await emitWebhookEvent(
      email.workspaceId,
      "application.created",
      { ...input.payload, eventId: input.domainEvent.eventId },
      {
        actorId: actorUserId ?? undefined,
        skipDomainEvent: true,
        eventId: input.domainEvent.eventId,
      },
    );
  }
  // The helper awaits durable outbox inserts before returning, so serverless
  // runtimes cannot finish the response before the emails are queued.
  if (selfServe) await sendApplicationReceivedEmails(email);
  await runHooksAfterCommit("created", input.created, db);

  if (!input.followUps) return;
  const candidateId = (input.payload.candidate as { id: string }).id;
  runAfterResponse(() =>
    runApplicationIntakeJobs({
      applicationId: email.applicationId,
      candidateId,
      workspaceId: email.workspaceId,
    }),
  );
}

// ---------------------------------------------------------------------------
// Internal API for writers that create applications their own way (a historical
// import). Each runs in the caller's transaction and checks no permission.
// ---------------------------------------------------------------------------

/**
 * The candidate an application is for: the given one, the live profile with the
 * submitted email, or a new one.
 */
export async function resolveApplicationCandidate(
  tx: Tx,
  input: {
    workspaceId: string;
    /** A profile that already applies to this job is refused (`alreadyApplied`). */
    jobId: string;
    candidate: CreateApplicationInput["candidate"];
    locale?: string | null;
    trashedProfile: ChannelPolicy["trashedProfile"];
  },
): Promise<
  | { ok: true; candidate: Candidate }
  | { ok: false; code: "candidateNotFound" | "alreadyApplied" | "candidateBeingCreated" }
> {
  const { workspaceId } = input;
  const locale = normalizeEmailLocale(input.locale);

  if (input.candidate.kind === "existing") {
    const [candidate] = await tx
      .select()
      .from(candidates)
      .where(
        and(
          eq(candidates.id, input.candidate.candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .for("key share")
      .limit(1);
    if (!candidate) return { ok: false, code: "candidateNotFound" };
    // Their own session does not outlive an erasure request or anonymization.
    if (input.candidate.form) {
      if (candidate.anonymizedAt || (await hasDeletionJob(tx, workspaceId, candidate.id))) {
        return { ok: false, code: "candidateNotFound" };
      }
    }
    return { ok: true, candidate: await fillLocale(tx, candidate, locale) };
  }

  const values = input.candidate.values;
  const [found] = await tx
    .select()
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        sql`lower(${candidates.email}) = ${values.email.toLowerCase()}`,
      ),
    )
    // A live profile wins over a trashed one with the same email.
    .orderBy(sql`${candidates.deletedAt} is not null`, asc(candidates.createdAt))
    // Waits for a merge or a retention run on this profile, then reads it again.
    .for("key share")
    .limit(1);

  if (found?.deletedAt && input.trashedProfile === "refuse") {
    return { ok: false, code: "candidateNotFound" };
  }
  // A trashed profile is never revived or updated from a self-service form.
  const existing = found && !found.deletedAt ? found : undefined;

  const submittedAddress = values.address ?? values.location ?? null;
  const educationEntries = normalizeEducationEntries(values.educationEntries);
  const experienceEntries = normalizeExperienceEntries(values.experienceEntries);

  if (existing) {
    // A profile with an erasure request, in any state, gets no new data: the
    // purge job would delete it together with the application.
    if (await hasDeletionJob(tx, workspaceId, existing.id)) {
      return { ok: false, code: "candidateNotFound" };
    }

    const live = await findLiveApplicationId(tx, {
      workspaceId,
      candidateId: existing.id,
      jobId: input.jobId,
    });
    if (live) return { ok: false, code: "alreadyApplied" };

    return { ok: true, candidate: await fillLocale(tx, existing, locale) };
  }

  const [created] = await tx
    .insert(candidates)
    .values({
      workspaceId,
      firstName: values.firstName,
      lastName: values.lastName,
      email: values.email,
      phone: values.phone,
      address: submittedAddress,
      linkedinUrl: values.linkedinUrl,
      githubUrl: values.githubUrl,
      websiteUrl: values.websiteUrl,
      avatarUrl: values.photoUrl,
      headline: values.headline,
      educationEntries,
      experienceEntries,
      skills: values.skills ?? [],
      experienceYears: values.experienceYears ?? null,
      preferredEmailLocale: locale,
    })
    .returning();
  if (!created) throw new Error("Candidate could not be created.");
  return { ok: true, candidate: created };
}

async function hasDeletionJob(tx: Tx, workspaceId: string, candidateId: string) {
  const [job] = await tx
    .select({ id: candidateDeletionJobs.id })
    .from(candidateDeletionJobs)
    .where(
      and(
        eq(candidateDeletionJobs.workspaceId, workspaceId),
        eq(candidateDeletionJobs.candidateId, candidateId),
      ),
    )
    .limit(1);
  return Boolean(job);
}

/**
 * The hiring team reads these from the profile. A detail the profile lacks is
 * added to it; one it already has changes only when the candidate asked.
 */
async function writeBackToProfile(
  tx: Tx,
  candidate: Candidate,
  { values, saveToProfile }: { values: ApplicationFormValues; saveToProfile: boolean },
  config: ReturnType<typeof normalizeJobApplicationConfig>,
) {
  const next: Partial<typeof candidates.$inferInsert> = {};
  const text = [
    ["firstName", values.firstName],
    ["lastName", values.lastName],
    ["phone", values.phone],
    ["address", values.address],
    ["headline", values.headline],
    ["linkedinUrl", values.linkedinUrl],
    ["githubUrl", values.githubUrl],
    ["websiteUrl", values.websiteUrl],
    ["avatarUrl", values.photoUrl],
  ] as const;
  for (const [column, value] of text) {
    if (value && value !== candidate[column] && (saveToProfile || !candidate[column])) next[column] = value;
  }
  const { education, experience } = config.sections.profile;
  if (education.visibility !== "disabled" && values.educationEntries.length > 0 &&
      (saveToProfile || !candidate.educationEntries?.length)) {
    next.educationEntries = normalizeEducationEntries(values.educationEntries);
  }
  if (experience.visibility !== "disabled" && values.experienceEntries.length > 0 &&
      (saveToProfile || !candidate.experienceEntries?.length)) {
    next.experienceEntries = normalizeExperienceEntries(values.experienceEntries);
  }
  if (values.skills?.length && !(candidate.skills as string[] | null)?.length) next.skills = values.skills;
  if (values.experienceYears !== undefined && candidate.experienceYears === null) {
    next.experienceYears = values.experienceYears;
  }
  if (Object.keys(next).length === 0) return;
  await tx
    .update(candidates)
    .set({ ...next, updatedAt: new Date() })
    .where(and(eq(candidates.id, candidate.id), eq(candidates.workspaceId, candidate.workspaceId)));
  if (next.experienceEntries) await rewriteSearchText(tx, candidate.workspaceId, [candidate.id]);
}

/**
 * A candidate can have one live application per job. A rejected or withdrawn
 * one does not block applying again; an active or hired one does.
 */
export async function findLiveApplicationId(
  tx: Tx,
  input: { workspaceId: string; candidateId: string; jobId: string },
): Promise<string | null> {
  const [row] = await tx
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.candidateId, input.candidateId),
        eq(applications.jobId, input.jobId),
        inArray(applications.status, ["active", "hired"]),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * The position at the end of a stage's column. The lock is held until the
 * transaction ends, so insert the application before it does.
 */
export async function lockNextPipelineOrder(
  tx: Tx,
  workspaceId: string,
  stageId: string,
): Promise<number> {
  await lockApplicationPipelineOrder(tx, workspaceId, stageId);
  const [row] = await tx
    .select({
      value: sql<number>`coalesce(max(${applications.pipelineOrder}), 0) + 1`,
    })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.currentStageId, stageId),
      ),
    );
  return row?.value ?? 1;
}

/** Record the candidate's language on first contact, never overriding a choice. */
async function fillLocale(
  tx: Executor,
  candidate: Candidate,
  locale: EmailLocale | null,
): Promise<Candidate> {
  if (!locale || candidate.preferredEmailLocale) return candidate;
  const [updated] = await tx
    .update(candidates)
    .set({ preferredEmailLocale: locale })
    .where(eq(candidates.id, candidate.id))
    .returning();
  return updated ?? candidate;
}

async function storeAnswers(
  tx: Tx,
  input: {
    workspaceId: string;
    jobId: string;
    applicationId: string;
    questions: ReturnType<typeof normalizeJobApplicationConfig>["questions"];
    answers: Record<string, string>;
  },
) {
  const rows = await tx
    .select({ id: applicationQuestions.id, key: applicationQuestions.key })
    .from(applicationQuestions)
    .where(
      and(
        eq(applicationQuestions.workspaceId, input.workspaceId),
        eq(applicationQuestions.jobId, input.jobId),
      ),
    )
    .orderBy(asc(applicationQuestions.order));
  const rowByKey = new Map(rows.map((row) => [row.key, row.id]));

  // The job's current configuration decides which questions exist; a question
  // removed from the form is never asked again, even though its row is kept.
  const persistable = input.questions.flatMap((question) => {
    const dbId = rowByKey.get(question.id);
    return dbId
      ? [{ dbId, id: question.id, label: question.label, type: question.type, required: question.required }]
      : [];
  });
  const answerRows = buildQuestionAnswerRows({
    workspaceId: input.workspaceId,
    applicationId: input.applicationId,
    questions: persistable,
    answers: input.answers,
  }).filter((row) => row.answer.length > 0 && row.questionType !== "info");
  if (answerRows.length > 0) await tx.insert(applicationAnswers).values(answerRows);
}

/**
 * Who is emailed about a new application, and how: `decide()` applies the
 * audience (hiring team, or owners without one), access and preferences.
 */
async function loadHiringTeamRecipients(
  tx: Tx,
  workspaceId: string,
  applicationId: string,
): Promise<ApplicationReceivedEmail["ownerRecipients"]> {
  const { team } = await decide(
    {
      workspaceId,
      actorUserId: null,
      surface: "system",
      event: { kind: "team", type: "application.new", applicationId },
    },
    tx,
  );
  const modes = new Map(
    team.flatMap((row) => (row.email.mode === "off" ? [] : [[row.userId, row.email.mode] as const])),
  );
  if (modes.size === 0) return [];
  const rows = await tx
    .select({
      userId: authUsers.id,
      email: authUsers.email,
      preferredEmailLocale: authUsers.preferredEmailLocale,
    })
    .from(authUsers)
    .where(inArray(authUsers.id, [...modes.keys()]));
  return rows.map((row) => ({ ...row, mode: modes.get(row.userId)! }));
}
