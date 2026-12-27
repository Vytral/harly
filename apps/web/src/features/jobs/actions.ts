"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "@/i18n/server";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import {
  applications,
  candidates,
  db,
  jobs,
  workspaceSettings,
} from "@harly/db";

import {
  createJob,
  getDashboardJob,
  getWorkspaceTimeZoneForJobs,
  JobCreatePublishError,
  permanentlyDeleteJob,
  updateJob,
} from "./data";
import { getPublishBlockers, jobFormSchema } from "./validation";
import { duplicateJob } from "./duplicate";
import {
  changeJobStatusForActor,
  checkJobCreateScope,
  restoreJobForActor,
  revalidateJobSurfaces,
  trashJobForActor,
} from "./status";
import { getJobTrashImpact } from "./lifecycle";
import { JOB_CLOSED_REASONS, type JobTrashImpact } from "./lifecycle-constants";
import { normalizeValidThrough } from "./valid-through";
import {
  can,
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { generateJobDraftWithAI } from "@/lib/ai/surfaces/generate-job";
import type { JobDraft } from "@/lib/ai/schemas";
import { normalizeCareerPageConfig } from "@/features/career-page/config";
import { normalizeJobApplicationConfig } from "./config";
import type { JobActionErrorKey } from "./action-errors";
import type { RejectTarget } from "@/features/rejection-reasons/shared";
import { operationPermission } from "@/features/workspaces/operation-permissions";

function parseJobFormData(formData: FormData) {
  return jobFormSchema.safeParse({
    title: formData.get("title"),
    slug: formData.get("slug"),
    department: formData.get("department"),
    location: formData.get("location"),
    employmentType: formData.get("employmentType"),
    workplaceType: formData.get("workplaceType"),
    experienceLevel: formData.get("experienceLevel"),
    education: formData.get("education"),
    evaluationMode: formData.get("evaluationMode"),
    keywordsJson: formData.get("keywordsJson"),
    description: formData.get("description"),
    contentSectionsJson: formData.get("contentSectionsJson"),
    salaryMin: formData.get("salaryMin"),
    salaryMax: formData.get("salaryMax"),
    currency: formData.get("currency"),
    salaryPeriod: formData.get("salaryPeriod"),
    officeAddress: formData.get("officeAddress"),
    jobLocationCountry: formData.get("jobLocationCountry"),
    jobLocationRegion: formData.get("jobLocationRegion"),
    remoteEligibleCountries: formData.get("remoteEligibleCountries"),
    validThrough: formData.get("validThrough"),
    officePhotosJson: formData.get("officePhotosJson"),
    applicationPhoneVisibility: formData.get("applicationPhoneVisibility"),
    applicationAddressVisibility: formData.get("applicationAddressVisibility"),
    applicationPhotoVisibility: formData.get("applicationPhotoVisibility"),
    applicationHeadlineVisibility: formData.get(
      "applicationHeadlineVisibility",
    ),
    applicationResumeVisibility: formData.get("applicationResumeVisibility"),
    applicationLinkedinVisibility: formData.get(
      "applicationLinkedinVisibility",
    ),
    applicationGithubVisibility: formData.get("applicationGithubVisibility"),
    applicationWebsiteVisibility: formData.get("applicationWebsiteVisibility"),
    applicationEducationVisibility: formData.get(
      "applicationEducationVisibility",
    ),
    applicationExperienceVisibility: formData.get(
      "applicationExperienceVisibility",
    ),
    applicationCoverLetterVisibility: formData.get(
      "applicationCoverLetterVisibility",
    ),
    applicationQuestionsJson: formData.get("applicationQuestionsJson"),
    applicationComplianceJson: formData.get("applicationComplianceJson"),
    openings: formData.get("openings"),
  });
}


export type JobActionState = {
  success: boolean;
  error?: string;
  code?: JobActionErrorKey;
};

/** Failed result with the translated message and the stable code the UI branches on. */
async function failure(code: JobActionErrorKey): Promise<JobActionState & { success: false }> {
  const t = await getTranslations("jobs.errors");
  return { success: false, error: t(code), code };
}

type ParsedJobForm =
  | { ok: true; values: Extract<ReturnType<typeof jobFormSchema.safeParse>, { success: true }>["data"] }
  | { ok: false; state: JobActionState & { success: false } };

async function readJobForm(formData: FormData): Promise<ParsedJobForm> {
  const parsed = parseJobFormData(formData);
  if (parsed.success) return { ok: true, values: parsed.data };
  const issue = parsed.error.issues[0];
  if (issue?.path[0] === "applicationQuestionsJson") {
    return { ok: false, state: await failure("questionsInvalid") };
  }
  const t = await getTranslations("jobs.errors");
  return {
    ok: false,
    state: { success: false, code: "invalidJob", error: issue?.message || t("invalidJob") },
  };
}

export type SaveJobResult = JobActionState & {
  jobId?: string;
  published?: boolean;
  /** Set when the job was saved as a draft although publishing was asked for. */
  draftReason?: "noPublishPermission";
};

const hiringTeamSchema = z.array(
  z.object({
    userId: z.string().min(1),
    role: z.enum(["recruiter", "hiring_manager", "interviewer"]),
  }),
).max(50);

/** The team picked on the new-job form. Setting a team needs `hiring_team:manage`. */
async function parseHiringTeam(formData: FormData) {
  const raw = formData.get("hiringTeamJson");
  if (typeof raw !== "string" || raw.trim() === "" || raw.trim() === "[]") return [];
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return "invalid" as const;
  }
  const parsed = hiringTeamSchema.safeParse(json);
  if (!parsed.success) return "invalid" as const;
  if (!(await can("hiring_team:manage"))) return "forbidden" as const;
  return parsed.data;
}

export async function createJobAction(formData: FormData): Promise<SaveJobResult> {
  const context = await requirePermission(operationPermission("job.create"));
  const form = await readJobForm(formData);
  if (!form.ok) return form.state;
  const { values } = form;

  // A role limited to a department or region must not create a job it cannot
  // open afterwards.
  const scope = await checkJobCreateScope(values.department);
  if (!scope.ok) return failure(scope.code);

  // Publishing is its own permission. Without it the job is still saved, as a
  // draft, and the caller is told so; it never creates and then fails to publish.
  const wantsPublish = formData.get("intent") !== "draft";
  const canPublish = wantsPublish && (await can("jobs:publish"));

  const team = await parseHiringTeam(formData);
  if (team === "forbidden") return failure("notPermitted");
  if (team === "invalid") return failure("invalidHiringTeamRole");

  let job;
  try {
    job = await createJob(values, { publish: canPublish, source: "dashboard", team });
  } catch (error) {
    if (error instanceof JobCreatePublishError) return failure(error.code);
    throw error;
  }

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "job.created",
    resourceType: "job",
    resourceId: job.id,
    severity: "info",
    metadata: { title: values.title, slug: values.slug, published: canPublish },
  });

  revalidateJobSurfaces(context.organization.slug, job);
  return {
    success: true,
    jobId: job.id,
    published: canPublish,
    draftReason: wantsPublish && !canPublish ? "noPublishPermission" : undefined,
  };
}

export async function updateJobAction(formData: FormData): Promise<SaveJobResult> {
  const jobId = String(formData.get("jobId") ?? "");
  const context = await requireJobPermission(operationPermission("job.update"), jobId);
  const form = await readJobForm(formData);
  if (!form.ok) return form.state;
  const { values } = form;

  const current = await getDashboardJob(jobId);
  if (!current) return failure("jobNotFound");

  // A missing questions payload means "not sent", never "delete them all".
  if (formData.get("applicationQuestionsJson") === null) {
    values.applicationConfig.questions = normalizeJobApplicationConfig(
      current.job.applicationConfig,
    ).questions;
  }
  // Same for the compliance switches: older clients and API callers omit them.
  if (formData.get("applicationComplianceJson") === null) {
    const { compliance } = normalizeJobApplicationConfig(current.job.applicationConfig);
    if (compliance) values.applicationConfig.compliance = compliance;
    else delete values.applicationConfig.compliance;
  }

  // Saving never changes status. A live job must stay publishable, though.
  if (current.job.status === "open") {
    const timeZone = await getWorkspaceTimeZoneForJobs(context.organization.id);
    const [blocker] = getPublishBlockers({
      description: values.description,
      contentSections: values.contentSections,
      validThrough: normalizeValidThrough(values.validThrough, timeZone),
    });
    if (blocker) return failure(blocker);
  }

  const job = await updateJob(jobId, values);
  if (!job) return failure("jobNotFound");

  revalidateJobSurfaces(context.organization.slug, job);
  return { success: true, jobId: job.id };
}

const changeStatusSchema = z.object({
  jobId: z.string().min(1),
  status: z.enum(["draft", "open", "closed"]),
  closedReason: z.enum(JOB_CLOSED_REASONS).optional(),
});

/**
 * Publish, unpublish or close a job. Returns a code instead of throwing, so the
 * dashboard can show the reason (a pending approval, a missing description)
 * even in production, where thrown messages are redacted.
 */
export async function changeJobStatusAction(
  input: z.input<typeof changeStatusSchema>,
): Promise<JobActionState> {
  const parsed = changeStatusSchema.safeParse(input);
  if (!parsed.success) return failure("invalidInput");
  const result = await changeJobStatusForActor({ ...parsed.data, source: "dashboard" });
  return result.ok ? { success: true } : failure(result.code);
}

export type TrashJobResult = JobActionState & { impact?: JobTrashImpact };

export async function trashJobAction(jobId: string): Promise<TrashJobResult> {
  const result = await trashJobForActor(jobId, "dashboard");
  if (result.ok) return { success: true };
  if (result.code === "jobHasActiveWork") {
    return { ...(await failure("jobHasActiveWork")), impact: result.impact };
  }
  return failure(result.code);
}

/** What is still alive on a job, shown before it goes to the trash. */
export async function getJobTrashImpactAction(
  jobId: string,
): Promise<{ success: true; impact: JobTrashImpact } | (JobActionState & { success: false })> {
  const context = await requireJobPermission(operationPermission("job.delete"), jobId);
  return {
    success: true,
    impact: await getJobTrashImpact(context.organization.id, jobId),
  };
}

/**
 * Candidates still in play on a job, for the "reject the rest" step of closing
 * or trashing it. Capped at what one rejection call accepts.
 */
export async function listJobRejectTargetsAction(jobId: string): Promise<
  | { success: true; targets: RejectTarget[]; total: number }
  | (JobActionState & { success: false })
> {
  const context = await requireJobPermission("candidates:reject", jobId);
  const rows = await db
    .select({
      applicationId: applications.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      jobTitle: jobs.title,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        eq(applications.workspaceId, context.organization.id),
        eq(applications.jobId, jobId),
        eq(applications.status, "active"),
        isNull(candidates.deletedAt),
      ),
    )
    .orderBy(desc(applications.appliedAt))
    .limit(100);
  const impact = await getJobTrashImpact(context.organization.id, jobId);
  return {
    success: true,
    total: impact.activeApplications,
    targets: rows.map((row) => ({
      applicationId: row.applicationId,
      candidateName: `${row.firstName} ${row.lastName}`.trim(),
      jobTitle: row.jobTitle,
    })),
  };
}

export async function restoreJobAction(jobId: string): Promise<JobActionState> {
  const result = await restoreJobForActor(jobId, "dashboard");
  return result.ok ? { success: true } : failure(result.code);
}

export async function duplicateJobAction(
  jobId: string,
): Promise<JobActionState & { jobId?: string }> {
  const result = await duplicateJob({ jobId, source: "dashboard" });
  if (result.ok) return { success: true, jobId: result.job.id };
  return failure(result.code);
}

export async function permanentlyDeleteJobAction(
  jobId: string,
): Promise<JobActionState> {
  const ctx = await requireJobPermission("jobs:delete", jobId, { trashed: true });
  const result = await permanentlyDeleteJob(jobId);

  if (!result.ok) {
    return failure(result.code);
  }

  await logAuditEvent({
    workspaceId: ctx.organization.id,
    actorId: ctx.user.id,
    actorEmail: ctx.user.email,
    action: "job.deleted",
    resourceType: "job",
    resourceId: jobId,
    severity: "critical",
  });

  revalidatePath("/dashboard/jobs");
  return { success: true };
}

export type GenerateJobDraftResult =
  | { ok: true; draft: JobDraft }
  | { ok: false; error: string; code: JobActionErrorKey };

async function generateFailure(code: JobActionErrorKey) {
  const t = await getTranslations("jobs.errors");
  return { ok: false as const, error: t(code), code };
}

/** AI job-description generator. Uses the workspace's configured provider key. */
export async function generateJobDraftAction(input: {
  title: string;
  department?: string;
  workplaceType?: string;
  keywords?: string[];
}): Promise<GenerateJobDraftResult> {
  const context = await requirePermission(operationPermission("job.create"));

  if (!input.title?.trim()) {
    return generateFailure("titleRequired");
  }

  const config = await getWorkspaceAiConfig(context.organization.id);
  if (!config) {
    return generateFailure("aiDraftNotConfigured");
  }

  try {
    const [settings] = await db
      .select({
        tagline: workspaceSettings.tagline,
        description: workspaceSettings.description,
        careerPageConfig: workspaceSettings.careerPageConfig,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, context.organization.id))
      .limit(1);
    const career = normalizeCareerPageConfig(settings?.careerPageConfig);
    const draft = await generateJobDraftWithAI(config, {
      title: input.title.trim(),
      department: input.department?.trim() || undefined,
      workplaceType: input.workplaceType,
      keywords: input.keywords,
      brand: {
        name: context.organization.name,
        tagline: settings?.tagline,
        description: settings?.description,
        careerHeadline: career.hero.headline,
        careerSubhead: career.hero.subhead,
        careerIntro: career.intro.body,
        values: career.values.enabled ? career.values.items : [],
      },
    });
    return { ok: true, draft };
  } catch (error) {
    return generateFailure(isAiLimitError(error) ? "aiLimitReached" : "aiGenerationFailed");
  }
}

export type GenerateQuestionsResult =
  | {
      ok: true;
      questions: Array<{
        label: string;
        type: "text" | "textarea";
        placeholder: string;
      }>;
    }
  | { ok: false; error: string; code: JobActionErrorKey; reason?: "not_configured" };

export async function generateScreeningQuestionsAction(input: {
  title: string;
  description?: string | null;
  requirements?: string | null;
  keywords?: string[];
}): Promise<GenerateQuestionsResult> {
  const context = await requirePermission(operationPermission("job.create"));

  if (!input.title?.trim()) {
    return generateFailure("titleRequired");
  }

  const config = await getWorkspaceAiConfig(context.organization.id);
  if (!config) {
    return {
      ...(await generateFailure("aiQuestionsNotConfigured")),
      reason: "not_configured",
    };
  }

  try {
    const { generateScreeningQuestionsWithAI } =
      await import("@/lib/ai/surfaces/generate-questions");
    const questions = await generateScreeningQuestionsWithAI(config, {
      title: input.title.trim(),
      description: input.description,
      requirements: input.requirements,
      keywords: input.keywords,
    });
    return { ok: true, questions };
  } catch (error) {
    return generateFailure(isAiLimitError(error) ? "aiLimitReached" : "aiGenerationFailed");
  }
}
