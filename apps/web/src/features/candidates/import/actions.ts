"use server";

import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { candidates, db, jobs } from "@harly/db";
import {
  createApplicationInTx,
  type ApplicationCreatedEffects,
} from "@/features/applications/create-application";
import { isJobOpenForApplications } from "@/features/jobs/visibility";
import { isDemoMode } from "@harly/config";

import { requireJobPermission } from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";
import {
  fetchGreenhouseCandidateImportRows,
  GreenhouseImportError,
} from "./greenhouse";
import {
  fetchWorkableCandidateImportRows,
  WorkableImportError,
} from "./workable";
import { fetchAshbyCandidateImportRows, AshbyImportError } from "./ashby";
import { fetchLeverCandidateImportRows, LeverImportError } from "./lever";
import { fetchJoinCandidateImportRows, JoinImportError } from "./join";
import { providerErrorMessage } from "./provider-messages";

const log = createLogger("candidate-import");

/** Zod messages are i18n ids; anything else passes through unchanged. */
async function issueMessage(message: string | undefined, fallbackId: string) {
  const t = await getTranslations("server.candidates.validation");
  if (!message) return t(fallbackId);
  return t.has(message) ? t(message) : message;
}

const optionalText = z
  .string()
  .trim()
  .transform((value) => (value.length > 0 ? value : null));

const optionalImportedText = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
  });

const importedStringList = z
  .string()
  .optional()
  .transform((value) => {
    try {
      const parsed: unknown = JSON.parse(value ?? "[]");
      return Array.isArray(parsed)
        ? parsed
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean)
            .slice(0, 100)
        : [];
    } catch {
      return [];
    }
  });

const importedEducationEntries = z
  .string()
  .optional()
  .transform((value) => {
    try {
      const parsed: unknown = JSON.parse(value ?? "[]");
      return Array.isArray(parsed)
        ? parsed.filter(
            (
              entry,
            ): entry is {
              id: string;
              school: string;
              degree: string | null;
              field: string | null;
              startDate: string | null;
              endDate: string | null;
              description: string | null;
            } =>
              typeof entry === "object" &&
              entry !== null &&
              typeof (entry as { id?: unknown }).id === "string" &&
              typeof (entry as { school?: unknown }).school === "string",
          )
        : [];
    } catch {
      return [];
    }
  });

const importedExperienceEntries = z
  .string()
  .optional()
  .transform((value) => {
    try {
      const parsed: unknown = JSON.parse(value ?? "[]");
      return Array.isArray(parsed)
        ? parsed.filter(
            (
              entry,
            ): entry is {
              id: string;
              company: string;
              title: string;
              startDate: string | null;
              endDate: string | null;
              current: boolean | null;
              location: string | null;
              description: string | null;
            } =>
              typeof entry === "object" &&
              entry !== null &&
              typeof (entry as { id?: unknown }).id === "string" &&
              typeof (entry as { company?: unknown }).company === "string" &&
              typeof (entry as { title?: unknown }).title === "string",
          )
        : [];
    } catch {
      return [];
    }
  });

const optionalProfileUrl = z.string().transform((value) => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withProtocol = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  return URL.canParse(withProtocol) ? withProtocol : null;
});

const importRowSchema = z.object({
  firstName: z.string().trim().min(1, "firstNameRequired"),
  lastName: z.string().trim().min(1, "lastNameRequired"),
  email: z
    .string()
    .trim()
    .email("invalidEmailAddress")
    .transform((value) => value.toLowerCase()),
  phone: optionalText,
  location: optionalText,
  linkedinUrl: optionalProfileUrl,
  githubUrl: optionalProfileUrl,
  websiteUrl: optionalProfileUrl,
  headline: optionalText,
  summary: optionalImportedText,
  skills: importedStringList,
  educationEntries: importedEducationEntries,
  experienceEntries: importedExperienceEntries,
});

const importSchema = z.object({
  jobId: z.uuid(),
  rows: z
    .array(
      z.object({
        rowNumber: z.number().int().min(2),
        values: z.record(z.string(), z.string()),
      }),
    )
    .min(1, "noRowsToImport")
    .max(500, "maxRowsPerImport"),
});

export type ImportCandidatesResult =
  | {
      success: true;
      imported: number;
      alreadyInPipeline: number;
      errors: { row: number; email: string; reason: string }[];
    }
  | { success: false; error: string };

type GreenhouseImportProgress = Omit<
  Extract<ImportCandidatesResult, { success: true }>,
  "success"
> & { skipped?: number };

type GreenhouseImportResult =
  | (GreenhouseImportProgress & { success: true })
  | { success: false; error: string; partial?: GreenhouseImportProgress };

/** External ATS importers call third-party APIs with visitor-supplied keys;
 * the public demo has no reason to make those outbound requests. */

/** Imports a full Greenhouse candidate export into one existing Harly pipeline.
 * The credential is used only for this request and is never written to the DB or logs. */
export async function importGreenhouseCandidatesAction(input: {
  jobId: string;
  apiKey: string;
}): Promise<GreenhouseImportResult> {
  const t = await getTranslations("server.candidates.import");
  if (isDemoMode()) return { success: false as const, error: t("importDisabledInDemo") };
  if (
    !z.uuid().safeParse(input.jobId).success ||
    typeof input.apiKey !== "string"
  ) {
    return { success: false, error: t("invalidGreenhouseRequest") };
  }
  try {
    await requireJobPermission("candidates:edit", input.jobId);
  } catch (error) {
    log.error(error, "Greenhouse import permission failed");
    return {
      success: false,
      error: t("noPermissionToAddCandidates"),
    };
  }
  const totals: GreenhouseImportProgress = {
    imported: 0,
    alreadyInPipeline: 0,
    errors: [],
  };
  let completedBatches = 0;
  const apiKey = input.apiKey.trim();
  try {
    const exportRows = await fetchGreenhouseCandidateImportRows(apiKey);
    totals.skipped = exportRows.skipped;
    for (let start = 0; start < exportRows.rows.length; start += 500) {
      const result = await importCandidatesAction({
        jobId: input.jobId,
        rows: exportRows.rows.slice(start, start + 500),
      });
      if (!result.success) {
        return completedBatches > 0 ? { ...result, partial: totals } : result;
      }
      totals.imported += result.imported;
      totals.alreadyInPipeline += result.alreadyInPipeline;
      totals.errors.push(...result.errors);
      completedBatches += 1;
    }
    return { success: true, ...totals };
  } catch (error) {
    const progress = completedBatches > 0 ? { partial: totals } : {};
    if (error instanceof GreenhouseImportError) {
      return { success: false, error: await providerErrorMessage(error.message), ...progress };
    }
    log.error(error, "Greenhouse candidate import failed");
    return { success: false, error: t("importFailedGreenhouse"), ...progress };
  }
}

export async function importWorkableCandidatesAction(input: {
  jobId: string;
  subdomain: string;
  apiToken: string;
}): Promise<ImportCandidatesResult & { skipped?: number }> {
  const t = await getTranslations("server.candidates.import");
  if (isDemoMode()) return { success: false as const, error: t("importDisabledInDemo") };
  if (
    !z.uuid().safeParse(input.jobId).success ||
    typeof input.subdomain !== "string" ||
    typeof input.apiToken !== "string"
  )
    return { success: false, error: t("invalidWorkableRequest") };
  try {
    await requireJobPermission("candidates:edit", input.jobId);
    const exportRows = await fetchWorkableCandidateImportRows(input);
    if (exportRows.rows.length === 0)
      return {
        success: true,
        imported: 0,
        alreadyInPipeline: 0,
        errors: [],
        skipped: exportRows.skipped,
      };
    const totals = {
      imported: 0,
      alreadyInPipeline: 0,
      errors: [] as { row: number; email: string; reason: string }[],
    };
    for (let start = 0; start < exportRows.rows.length; start += 500) {
      const result = await importCandidatesAction({
        jobId: input.jobId,
        rows: exportRows.rows.slice(start, start + 500),
      });
      if (!result.success) return result;
      totals.imported += result.imported;
      totals.alreadyInPipeline += result.alreadyInPipeline;
      totals.errors.push(...result.errors);
    }
    return { success: true, ...totals, skipped: exportRows.skipped };
  } catch (error) {
    if (error instanceof WorkableImportError)
      return { success: false, error: await providerErrorMessage(error.message) };
    log.error(error, "Workable candidate import failed");
    return {
      success: false,
      error: t("importFailedWorkable"),
    };
  }
}

export async function importAshbyCandidatesAction(input: {
  jobId: string;
  apiKey: string;
}): Promise<ImportCandidatesResult & { skipped?: number }> {
  const t = await getTranslations("server.candidates.import");
  if (isDemoMode()) return { success: false as const, error: t("importDisabledInDemo") };
  if (
    !z.uuid().safeParse(input.jobId).success ||
    typeof input.apiKey !== "string"
  )
    return { success: false, error: t("invalidAshbyRequest") };
  try {
    await requireJobPermission("candidates:edit", input.jobId);
    const exportRows = await fetchAshbyCandidateImportRows(input.apiKey);
    if (exportRows.rows.length === 0)
      return {
        success: true,
        imported: 0,
        alreadyInPipeline: 0,
        errors: [],
        skipped: exportRows.skipped,
      };
    const totals = {
      imported: 0,
      alreadyInPipeline: 0,
      errors: [] as { row: number; email: string; reason: string }[],
    };
    for (let start = 0; start < exportRows.rows.length; start += 500) {
      const result = await importCandidatesAction({
        jobId: input.jobId,
        rows: exportRows.rows.slice(start, start + 500),
      });
      if (!result.success) return result;
      totals.imported += result.imported;
      totals.alreadyInPipeline += result.alreadyInPipeline;
      totals.errors.push(...result.errors);
    }
    return { success: true, ...totals, skipped: exportRows.skipped };
  } catch (error) {
    if (error instanceof AshbyImportError)
      return { success: false, error: await providerErrorMessage(error.message) };
    log.error(error, "Ashby candidate import failed");
    return { success: false, error: t("importFailedAshby") };
  }
}

export async function importLeverCandidatesAction(input: {
  jobId: string;
  apiKey: string;
}): Promise<ImportCandidatesResult & { skipped?: number }> {
  const t = await getTranslations("server.candidates.import");
  if (isDemoMode()) return { success: false as const, error: t("importDisabledInDemo") };
  if (
    !z.uuid().safeParse(input.jobId).success ||
    typeof input.apiKey !== "string"
  )
    return { success: false, error: t("invalidLeverRequest") };
  try {
    await requireJobPermission("candidates:edit", input.jobId);
    const exportRows = await fetchLeverCandidateImportRows(input.apiKey);
    if (exportRows.rows.length === 0)
      return {
        success: true,
        imported: 0,
        alreadyInPipeline: 0,
        errors: [],
        skipped: exportRows.skipped,
      };
    const totals = {
      imported: 0,
      alreadyInPipeline: 0,
      errors: [] as { row: number; email: string; reason: string }[],
    };
    for (let start = 0; start < exportRows.rows.length; start += 500) {
      const result = await importCandidatesAction({
        jobId: input.jobId,
        rows: exportRows.rows.slice(start, start + 500),
      });
      if (!result.success) return result;
      totals.imported += result.imported;
      totals.alreadyInPipeline += result.alreadyInPipeline;
      totals.errors.push(...result.errors);
    }
    return { success: true, ...totals, skipped: exportRows.skipped };
  } catch (error) {
    if (error instanceof LeverImportError)
      return { success: false, error: await providerErrorMessage(error.message) };
    log.error(error, "Lever candidate import failed");
    return { success: false, error: t("importFailedLever") };
  }
}

/** Imports JOIN applications into one existing Harly pipeline. The API token is
 * used only for this request and is never persisted or written to logs. */
export async function importJoinCandidatesAction(input: {
  jobId: string;
  apiToken: string;
}): Promise<ImportCandidatesResult & { skipped?: number }> {
  const t = await getTranslations("server.candidates.import");
  if (isDemoMode()) return { success: false as const, error: t("importDisabledInDemo") };
  if (
    !z.uuid().safeParse(input.jobId).success ||
    typeof input.apiToken !== "string"
  ) {
    return { success: false, error: t("invalidJoinRequest") };
  }
  try {
    await requireJobPermission("candidates:edit", input.jobId);
    const exportRows = await fetchJoinCandidateImportRows(input.apiToken);
    if (exportRows.rows.length === 0) {
      return {
        success: true,
        imported: 0,
        alreadyInPipeline: 0,
        errors: [],
        skipped: exportRows.skipped,
      };
    }
    const totals = {
      imported: 0,
      alreadyInPipeline: 0,
      errors: [] as { row: number; email: string; reason: string }[],
    };
    for (let start = 0; start < exportRows.rows.length; start += 500) {
      const result = await importCandidatesAction({
        jobId: input.jobId,
        rows: exportRows.rows.slice(start, start + 500),
      });
      if (!result.success) return result;
      totals.imported += result.imported;
      totals.alreadyInPipeline += result.alreadyInPipeline;
      totals.errors.push(...result.errors);
    }
    return { success: true, ...totals, skipped: exportRows.skipped };
  } catch (error) {
    if (error instanceof JoinImportError)
      return { success: false, error: await providerErrorMessage(error.message) };
    log.error(error, "JOIN candidate import failed");
    return { success: false, error: t("importFailedJoin") };
  }
}

export async function importCandidatesAction(input: {
  jobId: string;
  rows: { rowNumber: number; values: Record<string, string> }[];
}): Promise<ImportCandidatesResult> {
  const t = await getTranslations("server.candidates.import");
  const parsed = importSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidImportData"),
    };
  }

  let context;
  try {
    context = await requireJobPermission("candidates:edit", parsed.data.jobId);
  } catch (error) {
    log.error(error, "importCandidatesAction permission failed");
    return {
      success: false,
      error: t("noPermissionToAddCandidates"),
    };
  }
  const workspaceId = context.organization.id;

  const [job] = await db
    .select({
      id: jobs.id,
      status: jobs.status,
      publishedAt: jobs.publishedAt,
      validThrough: jobs.validThrough,
      deletedAt: jobs.deletedAt,
    })
    .from(jobs)
    .where(
      and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, parsed.data.jobId)),
    )
    .limit(1);

  if (!job || job.deletedAt) {
    return { success: false, error: t("jobNotFound") };
  }
  // Drafts, closed and expired jobs take no applications, imported or not.
  if (!isJobOpenForApplications(job)) {
    return { success: false, error: t("jobNotOpen") };
  }

  let imported = 0;
  let alreadyInPipeline = 0;
  const errors: { row: number; email: string; reason: string }[] = [];
  const deliveries: ApplicationCreatedEffects[] = [];

  for (const importedRow of parsed.data.rows) {
    const raw = importedRow.values;
    const row = importRowSchema.safeParse(raw);
    if (!row.success) {
      errors.push({
        row: importedRow.rowNumber,
        email: raw.email ?? "",
        reason: await issueMessage(row.error.issues[0]?.message, "invalidRow"),
      });
      continue;
    }
    const values = row.data;

    try {
      // Every row is its own transaction: one bad row never rolls back the rest.
      const outcome = await db.transaction(async (tx) => {
        const [existingCandidate] = await tx
          .select({ id: candidates.id, deletedAt: candidates.deletedAt })
          .from(candidates)
          .where(
            and(
              eq(candidates.workspaceId, workspaceId),
              sql`lower(${candidates.email}) = ${values.email}`,
            ),
          )
          .limit(1);
        if (existingCandidate?.deletedAt) return { kind: "trashed" as const };

        const candidateId =
          existingCandidate?.id ??
          (
            await tx
              .insert(candidates)
              .values({
                workspaceId,
                firstName: values.firstName,
                lastName: values.lastName,
                email: values.email,
                phone: values.phone,
                location: values.location,
                linkedinUrl: values.linkedinUrl,
                githubUrl: values.githubUrl,
                websiteUrl: values.websiteUrl,
                headline: values.headline,
                summary: values.summary,
                skills: values.skills,
                educationEntries: values.educationEntries,
                experienceEntries: values.experienceEntries,
              })
              .returning({ id: candidates.id })
          )[0]?.id;
        if (!candidateId) throw new Error("Candidate could not be created.");

        const created = await createApplicationInTx(tx, {
          workspaceId,
          jobId: job.id,
          channel: "csv_import",
          candidate: { kind: "existing", candidateId },
          actorUserId: context.user.id,
        });
        return { kind: "application" as const, created };
      });

      if (outcome.kind === "trashed") {
        errors.push({
          row: importedRow.rowNumber,
          email: values.email,
          reason: t("candidateInTrash"),
        });
      } else if (outcome.created.ok) {
        imported += 1;
        deliveries.push(outcome.created.effects);
      } else if (outcome.created.code === "alreadyApplied") {
        alreadyInPipeline += 1;
      } else if (outcome.created.code === "notAccepting") {
        errors.push({
          row: importedRow.rowNumber,
          email: values.email,
          reason: t("noOpenPipelineStage"),
        });
      } else {
        errors.push({
          row: importedRow.rowNumber,
          email: values.email,
          reason: t("importRowFailed"),
        });
      }
    } catch (error) {
      log.error(error, "importCandidatesAction row import failed");
      errors.push({
        row: importedRow.rowNumber,
        email: values.email,
        reason: t("importRowFailed"),
      });
    }
  }

  revalidatePath("/dashboard/candidates");
  revalidatePath("/dashboard/pipeline");
  // Events, webhooks and the usual follow-up work, now that the rows are stored.
  for (const delivery of deliveries) await delivery.run();

  return { success: true, imported, alreadyInPipeline, errors };
}
