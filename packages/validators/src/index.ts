import { z } from "zod";

// Shared primitives

export const maxResumeFileSize = 10 * 1024 * 1024;
export const maxImageFileSize = 5 * 1024 * 1024;

export const allowedResumeContentTypes = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
  "application/json",
] as const;

export const allowedImageContentTypes = [
  "image/png",
  "image/jpeg",
  "image/svg+xml",
  "image/webp",
] as const;

export const optionalTrimmedString = z
  .unknown()
  .transform((value) => (typeof value === "string" ? value.trim() : ""))
  .transform((value) => (value.length > 0 ? value : undefined));

/**
 * True for an absolute URL that uses http or https. Candidate profile links are
 * rendered as clickable links, so schemes such as `javascript:`, `data:` or
 * `ftp:` must never be stored.
 */
export function isHttpUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const protocol = new URL(value).protocol;
  return protocol === "http:" || protocol === "https:";
}

/** The one schema for a required http(s) URL (candidate profile links). */
export const httpUrlSchema = z
  .url({ protocol: /^https?$/, message: "URL must use http or https." })
  .max(2048);

export const optionalHttpsUrlSchema = optionalTrimmedString.refine(
  (value) => !value || (URL.canParse(value) && value.startsWith("https://")),
  "URL must use HTTPS.",
);

export const optionalNonNegativeIntSchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform((value, ctx) => {
    if (value === null || value === undefined || value === "") return undefined;
    const number = typeof value === "number" ? value : Number(value);
    if (!Number.isInteger(number) || number < 0) {
      ctx.addIssue({ code: "custom", message: "Expected a non-negative integer." });
      return z.NEVER;
    }
    return number;
  });

export const resumeUploadRequestSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.enum(allowedResumeContentTypes),
  contentLength: z.number().int().positive().max(maxResumeFileSize),
});

export const imageUploadRequestSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.enum(allowedImageContentTypes),
  contentLength: z.number().int().positive().max(maxImageFileSize),
});

export const inviteEmailSchema = z.string().trim().toLowerCase().email();
export const invitationSchema = z.object({
  email: inviteEmailSchema,
  role: z.enum(["admin", "recruiter", "hiring_manager"]).default("recruiter"),
});

// Public API v1 request contracts

const employmentType = z.enum(["full_time", "part_time", "contract", "internship"]);
const workplaceType = z.enum(["remote", "hybrid", "onsite"]);
const jobStatus = z.enum(["draft", "open", "closed"]);
const nullableString = z.string().trim().max(20_000).nullish();
const nullableUuid = z.uuid().nullish();
const nullableIsoDateTime = z.iso.datetime().nullish();

const candidateEducationEntrySchema = z.object({
  id: z.string().trim().min(1).max(120),
  school: z.string().trim().min(1).max(500),
  degree: z.string().trim().max(20_000).nullable().default(null),
  field: z.string().trim().max(20_000).nullable().default(null),
  startDate: z.string().trim().max(20_000).nullable().default(null),
  endDate: z.string().trim().max(20_000).nullable().default(null),
  description: z.string().trim().max(20_000).nullable().default(null),
});

export const candidateExperienceEntrySchema = z.object({
  id: z.string().trim().min(1).max(120),
  company: z.string().trim().min(1).max(500),
  title: z.string().trim().min(1).max(500),
  startDate: z.string().trim().max(20_000).nullable().default(null),
  endDate: z.string().trim().max(20_000).nullable().default(null),
  current: z.boolean().nullable().default(null),
  location: z.string().trim().max(20_000).nullable().default(null),
  description: z.string().trim().max(20_000).nullable().default(null),
});

type JobSalaryValues = {
  salaryMin?: number | null;
  salaryMax?: number | null;
  currency?: string | null;
  salaryPeriod?: "annual" | "monthly" | "hourly" | string | null;
};

/**
 * The salary rules for a job as plain issues, so they can run against a full
 * record (for example an existing job merged with a partial update) and not
 * only against the fields of one request body.
 */
export function jobSalaryIssues(
  values: JobSalaryValues,
): { path: "salaryMax" | "currency" | "salaryPeriod"; message: string }[] {
  const issues: { path: "salaryMax" | "currency" | "salaryPeriod"; message: string }[] = [];
  if (
    values.salaryMin != null &&
    values.salaryMax != null &&
    values.salaryMin > values.salaryMax
  ) {
    issues.push({
      path: "salaryMax",
      message:
        "Maximum salary must be greater than or equal to minimum salary.",
    });
  }
  const hasAmount = values.salaryMin != null || values.salaryMax != null;
  if (hasAmount && !values.currency) {
    issues.push({
      path: "currency",
      message: "Currency is required when a salary amount is specified.",
    });
  }
  if (hasAmount && !values.salaryPeriod) {
    issues.push({
      path: "salaryPeriod",
      message: "Pay period is required when a salary amount is specified.",
    });
  }
  return issues;
}

function refineJobSalary(values: JobSalaryValues, ctx: z.RefinementCtx) {
  for (const issue of jobSalaryIssues(values)) {
    ctx.addIssue({ code: "custom", path: [issue.path], message: issue.message });
  }
}

const jobFields = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(50_000),
  slug: z.string().trim().max(200).optional(),
  department: nullableString,
  location: nullableString,
  employmentType,
  workplaceType,
  status: jobStatus.optional(),
  requirements: nullableString,
  benefits: nullableString,
  keywords: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  salaryMin: z.number().int().nonnegative().nullish(),
  salaryMax: z.number().int().nonnegative().nullish(),
  currency: z.string().trim().max(8).nullish(),
  salaryPeriod: z.enum(["annual", "monthly", "hourly"]).nullish(),
  /** How many hires fill the job; it closes itself when that many are hired. */
  openings: z.number().int().min(1).max(500).optional(),
});

export function jobReadableText(html?: string | null): string {
  return (html ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#0*160;|&#x0*a0;/gi, " ")
    .trim();
}

/** The same readable-description rule applies to dashboard and API publishing. */
export function isPublishableJobDescription(description?: string | null): boolean {
  const text = jobReadableText(description);
  return text.length >= 10 &&
    text.toLowerCase() !== "describe the role, the team, and the impact this person will have.";
}
// A job needs only a title to exist. Description is optional while drafting;
// employment/workplace type fall back to sensible defaults. Publishing
// (status "open") needs readable content, mirroring the dashboard rule.
export const jobCreateSchema = jobFields
  .extend({
    description: z.string().trim().max(50_000).default(""),
    employmentType: employmentType.default("full_time"),
    workplaceType: workplaceType.default("remote"),
  })
  .superRefine(refineJobSalary)
  .superRefine((values, ctx) => {
    if (values.status === "open" && !isPublishableJobDescription(values.description)) {
      ctx.addIssue({
        code: "custom",
        path: ["description"],
        message: "Add a readable description before publishing a job.",
      });
    }
  });
export const jobUpdateSchema = jobFields.partial().superRefine(refineJobSalary);

export const candidateCreateSchema = z.object({
  firstName: z.string().trim().min(1).max(120),
  lastName: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(320),
  phone: nullableString,
  address: nullableString,
  location: nullableString,
  headline: nullableString,
  summary: nullableString,
  linkedinUrl: httpUrlSchema.nullish(),
  githubUrl: httpUrlSchema.nullish(),
  websiteUrl: httpUrlSchema.nullish(),
  educationEntries: z.array(candidateEducationEntrySchema).max(100).nullish(),
  experienceEntries: z.array(candidateExperienceEntrySchema).max(100).nullish(),
});
export const candidateUpdateSchema = candidateCreateSchema.partial();

/**
 * The candidate's email in an operation that changes an application: `true`
 * send, `false` do not send, `"policy"` follow the workspace's stage email rule.
 * Omitted follows the rule too, and answers without `candidateEmail`.
 */
export const notifyCandidateSchema = z.union([z.boolean(), z.literal("policy")]).optional();
export const applicationCreateSchema = z.object({
  jobId: z.uuid(),
  candidateId: z.uuid(),
  source: z.string().trim().min(1).max(60).optional(),
  notifyCandidate: notifyCandidateSchema,
});
/**
 * Optional decision for `POST /applications/{id}/reject`, and for a move into a
 * rejected stage. Every field has a default so existing integrations keep
 * working: reason `other`; `sendEmail` true when rejecting directly and false
 * when a stage move rejects.
 */
export const applicationRejectSchema = z.object({
  reasonCode: z.string().trim().min(1).max(64).optional(),
  note: z.string().trim().max(2000).optional(),
  sendEmail: z.boolean().optional(),
  templateId: z.uuid().nullable().optional(),
  /**
   * Hold the rejection email back this many hours so the decision can still be
   * undone (0 sends at once). Same values as the dashboard's rejection dialog.
   */
  emailDelayHours: z
    .union([z.literal(0), z.literal(1), z.literal(4), z.literal(24), z.literal(72)])
    .optional(),
});
/** `POST /applications/{id}/reject`: `notifyCandidate` says the same as `sendEmail`. */
export const applicationRejectRequestSchema = applicationRejectSchema.extend({
  notifyCandidate: notifyCandidateSchema,
});
/**
 * Why a candidate is hired without an accepted offer. Hiring needs an accepted
 * offer on the application; with this reason the hire goes ahead and the reason
 * is recorded in the timeline and the `application.hired` webhook.
 */
export const hireWithoutOfferReasonSchema = z.string().trim().min(1).max(500);
/** Optional body of `POST /applications/{id}/hire`. */
export const applicationHireSchema = z.object({
  withoutOfferReason: hireWithoutOfferReasonSchema.optional(),
  notifyCandidate: notifyCandidateSchema,
});
export const applicationMoveSchema = z.object({
  toStageId: z.uuid(),
  rejection: applicationRejectSchema.optional(),
  /** For a destination of kind `hired`: see {@link applicationHireSchema}. */
  withoutOfferReason: hireWithoutOfferReasonSchema.optional(),
  notifyCandidate: notifyCandidateSchema,
});
/** The one editable field of an application: who owns it. Null clears the owner. */
export const applicationUpdateSchema = z.object({
  ownerId: z.string().min(1).max(200).nullable(),
});
export const applicationBulkCreateSchema = z.object({
  jobId: z.uuid(),
  candidateIds: z.array(z.uuid()).min(1).max(100),
  source: z.string().trim().min(1).max(60).optional(),
  notifyCandidate: notifyCandidateSchema,
});

/** Only events about these jobs. Null, or both lists empty, is every job. */
export const webhookFiltersSchema = z.object({
  jobIds: z.array(z.uuid()).max(500).optional(),
  departments: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
});
export const webhookCreateSchema = z.object({
  url: z.url(),
  events: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
  description: nullableString,
  filters: webhookFiltersSchema.nullish(),
});
export const webhookUpdateSchema = z.object({
  url: z.url().optional(),
  events: z.array(z.string().trim().min(1).max(120)).min(1).max(100).optional(),
  enabled: z.boolean().optional(),
  description: nullableString,
  filters: webhookFiltersSchema.nullish(),
  paused: z.boolean().optional(),
});
export const webhookBulkReplaySchema = z.object({
  since: z.iso.datetime({ offset: true }),
  status: z.array(z.enum(["failed", "dead_letter"])).min(1).max(2).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
export const webhookDeliveryReplaySchema = z.object({}).strict();

export const apiKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  type: z.enum(["publishable", "secret"]),
  scopes: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  expiresInDays: z.number().int().positive().max(3650).nullish(),
});

export const candidateNoteCreateSchema = z.object({
  body: z.string().trim().min(1).max(5_000),
  mentions: z.array(z.object({ userId: z.string().trim().min(1).max(120) })).max(20).optional(),
});
export const candidateTagCreateSchema = z.object({
  label: z.string().trim().min(1).max(40),
});

export const candidateFileUploadIntentSchema = resumeUploadRequestSchema;
export const candidateFileConfirmSchema = z.object({
  key: z.string().trim().min(1).max(1_024),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
});

const interviewShape = {
  type: z.enum(["screening", "culture_fit", "technical", "onsite", "final"]),
  mode: z.enum(["video", "phone", "onsite"]),
  scheduledAt: z.iso.datetime(),
  durationMins: z.number().int().min(5).max(480),
  /** The lead interviewer. */
  interviewerId: nullableString,
  /** Additional interviewers: one interview, one candidate invitation. */
  panelIds: z.array(z.string().trim().min(1)).max(20).optional(),
  title: nullableString,
  location: nullableString,
  /** Internal notes for the hiring team. Never sent to the candidate. */
  notes: nullableString,
  /** Shown to the candidate in the invitation email and the calendar event. */
  candidateMessage: nullableString,
  /** Where a video meeting is created. Defaults to the first connected provider. */
  meetingProvider: z
    .enum(["auto", "google_meet", "zoom", "teams", "jitsi", "external"])
    .optional(),
  /** Set false to schedule or change without emailing the candidate. Default true. */
  notifyCandidate: z.boolean().optional(),
};
export const interviewCreateSchema = z.object({
  candidateId: z.uuid(),
  applicationId: z.uuid(),
  ...interviewShape,
  durationMins: interviewShape.durationMins.default(45),
});
// Every field optional and no defaults: an update that omits the duration keeps
// the interview's own, it never resets it to 45.
export const interviewUpdateSchema = z.object(interviewShape).partial();

const offerFieldsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  salaryAmount: z.number().int().positive().max(100_000_000).nullable(),
  currency: z.string().trim().max(8).nullable(),
  salaryPeriod: z.enum(["annual", "monthly"]).nullable(),
  equity: z.string().trim().max(120).nullable(),
  startDate: nullableIsoDateTime,
  expiresAt: nullableIsoDateTime,
  notes: z.string().trim().max(5_000).nullable(),
  /** Workspace document template the offer letter is rendered from; null uses the standard letter. */
  letterTemplateId: z.uuid().nullable().optional(),
});
export const offerCreateSchema = offerFieldsSchema.extend({
  applicationId: z.uuid(),
  /** A declined, expired or withdrawn offer of the same application that this one replaces. */
  supersedesOfferId: z.uuid().nullable().optional(),
});
export const offerUpdateSchema = offerFieldsSchema.partial();
export const OFFER_DECLINE_REASON_CODES = [
  "compensation",
  "other_offer",
  "role_or_scope",
  "location_or_remote",
  "timing",
  "personal",
  "other",
] as const;
export const offerDecisionSchema = z.object({
  decision: z.enum(["accepted", "declined"]),
  /** When declining: why, as a category and optional free text. */
  declineReasonCode: z.enum(OFFER_DECLINE_REASON_CODES).nullable().optional(),
  declineReason: z.string().trim().max(2_000).nullable().optional(),
  notifyCandidate: notifyCandidateSchema,
});
export const offerApprovalRequestSchema = z.object({
  note: z.string().trim().max(2_000).nullable().optional(),
});
export const offerApprovalDecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  /** Required when rejecting. */
  comment: z.string().trim().max(2_000).nullable().optional(),
});
export const offerDeadlineSchema = z.object({
  expiresAt: z.iso.datetime(),
});

export const scorecardCreateSchema = z.object({
  candidateId: z.uuid(),
  applicationId: nullableUuid,
  stageId: nullableUuid,
  stageName: nullableString,
  // The interview the feedback is about. One scorecard per author and interview.
  interviewId: nullableUuid,
  rating: z.enum(["strong", "mixed", "weak"]),
  comment: nullableString,
  criteria: z.array(z.object({ label: z.string().trim().min(1).max(200), score: z.number().finite().optional() })).max(50).optional(),
});
export const scorecardUpdateSchema = scorecardCreateSchema.partial().omit({ candidateId: true });

export const taskCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2_000).nullish(),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  status: z.enum(["pending", "in_progress", "completed", "canceled"]).default("pending"),
  dueDate: nullableIsoDateTime,
  ownerId: z.string().trim().min(1).max(120),
  candidateId: nullableUuid,
  applicationId: nullableUuid,
  jobId: nullableUuid,
  interviewId: nullableUuid,
});
export const taskUpdateSchema = taskCreateSchema.partial();

/**
 * Mirrors `STAGE_KINDS` in `@harly/db` (packages/db/src/stage-kind.ts). The
 * validators package does not depend on the database package, so the list is
 * repeated here; a test in apps/web asserts the two stay identical.
 */
export const jobStageKindSchema = z.enum([
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
  "rejected",
  "withdrawn",
  "custom",
]);
export const jobStageCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  color: z.string().trim().max(32).nullish(),
  kind: jobStageKindSchema.optional(),
  /** Index among the job's active stages. Defaults to before the first terminal stage. */
  position: z.number().int().nonnegative().optional(),
  emailConfig: z.record(z.string(), z.unknown()).optional(),
});
/** Position is not patchable: moving a stage goes through the reorder endpoint. */
export const jobStageUpdateSchema = jobStageCreateSchema
  .omit({ position: true })
  .extend({
    /** Days an active application may sit in the stage before it counts as over SLA. Null uses the default. */
    slaDays: z.number().int().min(1).max(365).nullish(),
    /** What candidates read about what happens next while they are in the stage. Null or blank shows nothing. */
    candidateNextStep: z.string().trim().max(500).nullish(),
    /** Days after entering the stage by which candidates are told to expect news. Null uses the workspace value. */
    candidateResponseDays: z.number().int().min(1).max(365).nullish(),
  })
  .partial();
export const jobStageReorderSchema = z.object({
  stageIds: z.array(z.uuid()).min(1).max(100),
});
export const jobStageArchiveSchema = z.object({
  mergeIntoStageId: z.uuid().nullish(),
  notifyCandidate: notifyCandidateSchema,
});

export const poolEntryCreateSchema = z.object({
  candidateId: z.uuid(),
  jobId: nullableUuid,
  source: z.enum(["applied", "imported", "sourced", "referred"]).default("sourced"),
  reason: z.string().trim().max(500).nullish(),
});
