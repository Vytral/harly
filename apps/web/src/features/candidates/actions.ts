"use server";

import { createElement } from "react";
import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db } from "@harly/db";
import {
  activityEvents,
  applications,
  candidates,
  candidateFiles,
  candidateNotes,
  candidateTags,
  jobStages,
  jobs,
  member as authMembers,
  notifications,
  mailMessages,
  mailThreads,
  type CandidateExperienceEntry,
} from "@harly/db";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { isAiAnonymizationBlockedError } from "@/lib/ai/candidate-context";
import { isSampleEmailAddress } from "@/features/sample-data/constants";
import {
  composerAttachmentsSchema,
  decodeComposerAttachments,
  richBodyReact,
} from "@/features/mailbox/compose-shared";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { logAuditEvent } from "@/lib/audit-log";
import { getWorkspaceEmailSender } from "@/lib/email";
import { getInboundReplyTo } from "@/lib/email/inbound-token";
import { insertCanonicalMessage } from "@/lib/mail/canonical";
import { sendCanonicalEmail } from "@/lib/mail/send-canonical-email";
import { isMailUnificationEnabled } from "@/lib/mail/feature-flag";
import {
  requireApplicationPermission,
  requireCandidatePermission,
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
} from "@/server/events/emit";
import { serializeCandidate } from "./service";
import { EMAIL_DRAFT_TYPES, type EmailDraftType } from "./email-draft-types";
import { createScorecardForApi } from "@/features/scorecards/service";
import { ApiError } from "@harly/api";
import {
  candidateExperienceEntrySchema,
  isHttpUrl,
  scorecardCreateSchema,
} from "@harly/validators";
import {
  createReferralRecord,
  serializeReferral as serializeCandidateReferral,
} from "./referrals/service";
import { updateApplicationStatus } from "@/features/pipeline/actions";
import {
  rejectApplicationsSchema,
  rejectionDecisionSchema,
  type RejectApplicationsInput,
  type RejectionDecision,
} from "@/features/rejection-reasons/shared";
import { candidateScopeSql, jobScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import {
  permanentlyDeleteCandidate,
  restoreCandidate,
  trashCandidate,
  trashCandidates,
} from "./data";
import {
  listCandidateDirectory,
  type CandidateDirectoryFilters,
} from "./data";
import { toSafeCsv } from "@/lib/csv";
import {
  allowedResumeContentTypes,
  maxResumeFileSize,
} from "@/lib/storage-validation";
import {
  hasParsedResumeDetails,
  parseCandidateFileDetails,
} from "./resume-details";
import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { isCandidateEmailConflict } from "./create-candidate-errors";
import { isWorkspaceStorageKey } from "@/lib/storage-validation";
import { withNotificationCopy } from "@/features/notifications/copy";
import { createLogger } from "@/lib/logger";
import {
  enqueueCandidateDeletionJob,
  markCandidateDeletionBlocked,
  markCandidateDeletionCompleted,
  markCandidateDeletionFailed,
  requeueCandidateDeletionJob,
  startCandidateDeletionJob,
} from "./deletion-jobs";

export type CandidateActionState = {
  success: boolean;
  error?: string;
};

/** Zod messages are i18n ids; anything else (another area's English message) passes through. */
async function issueMessage(message: string | undefined, fallbackId: string) {
  const t = await getTranslations("server.candidates.validation");
  if (!message) return t(fallbackId);
  return t.has(message) ? t(message) : message;
}

const bulkStatusSchema = z.object({
  applicationIds: z.array(z.string().min(1)).min(1).max(200),
  status: z.enum(["active", "hired", "rejected", "withdrawn"]),
  rejection: rejectionDecisionSchema.optional(),
  /** Only read for "active": whether the candidate is told about the reactivation. */
  reactivation: z.object({ sendEmail: z.boolean() }).optional(),
});

const emailLog = createLogger("candidate-email");

const directoryExportSchema = z.object({
  query: z.string().trim().max(100).optional(),
  department: z.string().trim().max(120).optional(),
  role: z.string().trim().max(200).optional(),
  stage: z.string().trim().max(120).optional(),
  status: z.enum(["active", "hired", "rejected", "withdrawn"]).optional(),
  source: z.string().trim().max(120).optional(),
  tag: z.string().trim().max(120).optional(),
  sort: z.enum(["recent", "oldest", "modified", "name"]).optional(),
});

export async function exportCandidateDirectoryAction(input: CandidateDirectoryFilters) {
  const t = await getTranslations("server.candidates.actions");
  const parsed = directoryExportSchema.safeParse(input);
  if (!parsed.success) return { success: false as const, error: t("invalidExportFilters") };

  const context = await requirePermission("candidates:export");
  const pageSize = 100;
  const first = await listCandidateDirectory({ ...parsed.data, page: 1, pageSize });
  const maxRows = 10_000;
  if (first.total > maxRows) {
    return {
      success: false as const,
      error: t("exportTooLarge", { total: first.total, max: maxRows }),
    };
  }

  const rows = [...first.rows];
  for (let page = 2; page <= Math.ceil(first.total / pageSize); page++) {
    const next = await listCandidateDirectory({ ...parsed.data, page, pageSize });
    rows.push(...next.rows);
  }

  const csv = toSafeCsv([
    ["Full name", "Email", "Phone", "Location", "Role", "Department", "Stage", "Status", "Source", "Tags", "Applied at"],
    ...rows.map((row) => [
      row.fullName,
      row.email,
      row.phone ?? "",
      row.location ?? "",
      row.latestApplication?.jobTitle ?? "",
      row.latestApplication?.department ?? "",
      row.latestApplication?.currentStageName ?? "",
      row.latestApplication?.status ?? "",
      row.latestApplication?.source ?? "",
      row.tags.join("; "),
      row.latestApplication?.appliedAt.toISOString().slice(0, 10) ?? "",
    ]),
  ]);

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "candidates.exported",
    resourceType: "candidate_directory",
    severity: "info",
    metadata: { count: rows.length, filters: parsed.data },
  });

  return { success: true as const, csv, count: rows.length };
}

/**
 * Apply a status to many applications at once from the candidates list.
 *
 * In-app rejections use `rejectApplicationsAction` (reason required). A
 * "rejected" status sent here without `rejection` keeps the legacy behavior:
 * reason "Other", rejection email sent with the active template.
 */
export async function bulkUpdateCandidateStatusAction(input: {
  applicationIds: string[];
  status: "active" | "hired" | "rejected" | "withdrawn";
  rejection?: RejectionDecision;
  /** `sendEmail: false` reactivates quietly (the undo of a rejection). */
  reactivation?: { sendEmail: boolean };
}): Promise<{ success: boolean; error?: string; emailWarning?: string }> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = bulkStatusSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: t("invalidSelection") };
  }

  await requirePermission(
    parsed.data.status === "rejected" ? "candidates:reject" : "candidates:edit",
  );

  const { organization: workspace } = await getWorkspaceContext();
  const statusInput = {
    workspaceId: workspace.id,
    applicationIds: parsed.data.applicationIds,
    status: parsed.data.status,
    ...(parsed.data.status === "rejected" && parsed.data.rejection
      ? { rejection: parsed.data.rejection }
      : {}),
    // CONTRACT #2 (stream A1): `reactivation.sendEmail` is the no-email
    // reactivation option of updateApplicationStatus. Until it exists the
    // field is ignored and the reactivation behaves as before.
    ...(parsed.data.status === "active" && parsed.data.reactivation
      ? { reactivation: parsed.data.reactivation }
      : {}),
  };
  const result = await updateApplicationStatus(statusInput);

  if (result.success) {
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard/pipeline");
  }

  return result;
}

/**
 * Reject one or more applications from RejectDialog: a reason is required,
 * the note is internal, and `sendEmail` decides whether candidates get the
 * rejection email (individually, with `templateId` or the active template).
 * Permission: candidates:reject, checked per
 * application inside updateApplicationStatus.
 */
export async function rejectApplicationsAction(
  input: RejectApplicationsInput,
): Promise<{ success: boolean; error?: string; emailWarning?: string }> {
  const parsed = rejectApplicationsSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidRejection"),
    };
  }

  await requirePermission("candidates:reject");

  const { organization: workspace } = await getWorkspaceContext();
  const { applicationIds, ...rejection } = parsed.data;
  const result = await updateApplicationStatus({
    workspaceId: workspace.id,
    applicationIds,
    status: "rejected",
    rejection,
  });

  if (result.success) {
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard/pipeline");
  }

  return result;
}

const mentionSchema = z.object({
  userId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
});

const candidateNoteSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, "noteBodyRequired")
    .max(5000, "noteTooLong"),
  mentions: z.array(mentionSchema).max(20).default([]),
});

export type NoteMention = z.infer<typeof mentionSchema>;

const optionalText = z
  .string()
  .trim()
  .transform((value) => (value.length > 0 ? value : null));

const optionalHttpUrl = z
  .string()
  .trim()
  .transform((value) => (value.length > 0 ? value : null))
  .refine((value) => !value || isHttpUrl(value), "invalidUrl");

const candidateUpdateSchema = z.object({
  firstName: z.string().trim().min(1, "firstNameRequired"),
  lastName: z.string().trim().min(1, "lastNameRequired"),
  email: z.string().trim().email("invalidEmail"),
  phone: optionalText,
  address: optionalText,
  linkedinUrl: optionalHttpUrl,
  githubUrl: optionalHttpUrl,
  websiteUrl: optionalHttpUrl,
  avatarUrl: optionalText,
  headline: optionalText,
  summary: optionalText,
  experienceEntries: z.array(candidateExperienceEntrySchema).max(100).optional(),
});

const candidateFileSchema = z.object({
  fileName: z.string().trim().min(1, "filenameRequired").max(255),
  fileUrl: z.string().trim().min(1, "fileUrlRequired"),
  fileType: z.enum(allowedResumeContentTypes),
  fileSize: z.coerce
    .number()
    .int()
    .positive("fileRequired")
    .max(maxResumeFileSize, "fileTooLarge"),
  contentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/i, "invalidFileHash")
    .optional(),
});

export async function createCandidateNote(input: {
  candidateId: string;
  workspaceId: string;
  body: string;
  mentions?: NoteMention[];
}): Promise<{
  success: boolean;
  error?: string;
  note?: {
    id: string;
    body: string;
    createdAt: string;
    updatedAt: string;
    authorId: string;
    authorName: string;
    authorEmail: string;
    mentions: NoteMention[];
  };
}> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const parsed = candidateNoteSchema.safeParse({
      body: input.body,
      mentions: input.mentions ?? [],
    });

    if (!parsed.success) {
      return {
        success: false,
        error: await issueMessage(parsed.error.issues[0]?.message, "invalidNote"),
      };
    }

    const { organization: workspace, user } = await getWorkspaceContext();

    if (workspace.id !== input.workspaceId) {
      return {
        success: false,
        error: t("workspaceAccessDenied"),
      };
    }

    await requireCandidatePermission("collab:write", input.candidateId);

    // Only keep mentions that resolve to real members of this workspace.
    const memberRows = await db
      .select({ userId: authMembers.userId })
      .from(authMembers)
      .where(eq(authMembers.organizationId, workspace.id));
    const memberIds = new Set(memberRows.map((m) => m.userId));
    const seen = new Set<string>();
    const mentions = parsed.data.mentions.filter((m) => {
      if (!memberIds.has(m.userId) || seen.has(m.userId)) return false;
      seen.add(m.userId);
      return true;
    });

    const result = await db.transaction(async (tx) => {
      const [candidate] = await tx
        .select({
          id: candidates.id,
          firstName: candidates.firstName,
          lastName: candidates.lastName,
        })
        .from(candidates)
        .where(
          and(
            eq(candidates.id, input.candidateId),
            eq(candidates.workspaceId, input.workspaceId),
          ),
        )
        .limit(1);

      if (!candidate) {
        return { success: false, error: t("candidateNotFound") };
      }

      const [note] = await tx
        .insert(candidateNotes)
        .values({
          workspaceId: input.workspaceId,
          candidateId: input.candidateId,
          authorId: user.id,
          body: parsed.data.body,
          mentions,
        })
        .returning({
          id: candidateNotes.id,
          body: candidateNotes.body,
          createdAt: candidateNotes.createdAt,
          updatedAt: candidateNotes.updatedAt,
        });

      if (!note) {
        throw new Error("Note could not be created.");
      }

      await tx.insert(activityEvents).values({
        workspaceId: input.workspaceId,
        actorId: user.id,
        entityType: "candidate",
        entityId: input.candidateId,
        type: "note.added",
        metadata: {
          preview: parsed.data.body.slice(0, 100),
        },
      });

      // One "mentioned you" event per teammate , skips self-mentions.
      const notifiable = mentions.filter((m) => m.userId !== user.id);
      if (notifiable.length > 0) {
        await tx.insert(activityEvents).values(
          notifiable.map((m) => ({
            workspaceId: input.workspaceId,
            actorId: user.id,
            entityType: "candidate" as const,
            entityId: input.candidateId,
            type: "note.mentioned",
            metadata: {
              noteId: note.id,
              mentionedUserId: m.userId,
              mentionedName: m.name,
              preview: parsed.data.body.slice(0, 100),
            },
          })),
        );

        // Inbox delivery , one notification per mentioned teammate.
        await tx.insert(notifications).values(
          notifiable.map((m) => ({
            workspaceId: input.workspaceId,
            userId: m.userId,
            actorId: user.id,
            type: "note.mentioned",
            title: `${user.name} mentioned you on ${candidate.firstName} ${candidate.lastName}`,
            body: parsed.data.body.slice(0, 200),
            href: `/dashboard/candidates/${input.candidateId}`,
            metadata: withNotificationCopy(
              { noteId: note.id },
              {
                key: "noteMentioned",
                values: {
                  actor: user.name,
                  candidate: `${candidate.firstName} ${candidate.lastName}`,
                },
              },
            ),
          })),
        );
      }

      return {
        success: true,
        note: {
          id: note.id,
          body: note.body,
          createdAt: note.createdAt.toISOString(),
          updatedAt: note.updatedAt.toISOString(),
          authorId: user.id,
          authorName: user.name,
          authorEmail: user.email,
          mentions,
        },
      };
    });

    if (result.success) {
      revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    }

    return result;
  } catch (error) {
    const message = t("unableToCreateNote");

    console.error("Failed to create candidate note", error);

    return {
      success: false,
      error: message,
    };
  }
}

type NoteWriteContext = Awaited<ReturnType<typeof getWorkspaceContext>>;

/** The note's author, or a workspace owner or admin, may change or delete it. */
function mayModifyNote(context: NoteWriteContext, authorId: string) {
  return (
    context.user.id === authorId ||
    context.roleKey === "owner" ||
    context.roleKey === "admin"
  );
}

/**
 * Edit a note's text. The author or a workspace admin may; the note then shows
 * as edited (its updated time moves past its created time) and the change is
 * audited. Teammates newly mentioned by the edit are notified.
 */
export async function updateCandidateNote(input: {
  candidateId: string;
  workspaceId: string;
  noteId: string;
  body: string;
  mentions?: NoteMention[];
}): Promise<{
  success: boolean;
  error?: string;
  note?: { id: string; body: string; updatedAt: string; mentions: NoteMention[] };
}> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const parsed = candidateNoteSchema.safeParse({
      body: input.body,
      mentions: input.mentions ?? [],
    });
    if (!parsed.success) {
      return {
        success: false,
        error: await issueMessage(parsed.error.issues[0]?.message, "invalidNote"),
      };
    }

    const context = await getWorkspaceContext();
    const { organization: workspace, user } = context;
    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }
    await requireCandidatePermission("collab:write", input.candidateId);

    const [existing] = await db
      .select({
        id: candidateNotes.id,
        authorId: candidateNotes.authorId,
        mentions: candidateNotes.mentions,
      })
      .from(candidateNotes)
      .where(
        and(
          eq(candidateNotes.id, input.noteId),
          eq(candidateNotes.candidateId, input.candidateId),
          eq(candidateNotes.workspaceId, workspace.id),
        ),
      )
      .limit(1);
    if (!existing) return { success: false, error: t("noteNotFound") };
    if (!mayModifyNote(context, existing.authorId)) {
      return { success: false, error: t("noteNotYours") };
    }

    const memberRows = await db
      .select({ userId: authMembers.userId })
      .from(authMembers)
      .where(eq(authMembers.organizationId, workspace.id));
    const memberIds = new Set(memberRows.map((member) => member.userId));
    const seen = new Set<string>();
    const mentions = parsed.data.mentions.filter((mention) => {
      if (!memberIds.has(mention.userId) || seen.has(mention.userId)) return false;
      seen.add(mention.userId);
      return true;
    });
    const alreadyMentioned = new Set(
      (Array.isArray(existing.mentions) ? (existing.mentions as NoteMention[]) : []).map(
        (mention) => mention.userId,
      ),
    );

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(candidateNotes)
        .set({ body: parsed.data.body, mentions })
        .where(eq(candidateNotes.id, existing.id))
        .returning({ id: candidateNotes.id, updatedAt: candidateNotes.updatedAt });
      if (!row) throw new Error("Note could not be updated.");

      const newlyMentioned = mentions.filter(
        (mention) => mention.userId !== user.id && !alreadyMentioned.has(mention.userId),
      );
      if (newlyMentioned.length > 0) {
        const [candidate] = await tx
          .select({ firstName: candidates.firstName, lastName: candidates.lastName })
          .from(candidates)
          .where(eq(candidates.id, input.candidateId))
          .limit(1);
        const candidateName = candidate ? `${candidate.firstName} ${candidate.lastName}` : "";
        await tx.insert(notifications).values(
          newlyMentioned.map((mention) => ({
            workspaceId: workspace.id,
            userId: mention.userId,
            actorId: user.id,
            type: "note.mentioned",
            title: `${user.name} mentioned you on ${candidateName}`,
            body: parsed.data.body.slice(0, 200),
            href: `/dashboard/candidates/${input.candidateId}`,
            metadata: withNotificationCopy(
              { noteId: existing.id },
              { key: "noteMentioned", values: { actor: user.name, candidate: candidateName } },
            ),
          })),
        );
      }
      return row;
    });

    await logAuditEvent({
      workspaceId: workspace.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "candidate.note_edited",
      resourceType: "candidate_note",
      resourceId: existing.id,
      metadata: { candidateId: input.candidateId, byAuthor: existing.authorId === user.id },
    });

    revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    return {
      success: true,
      note: {
        id: updated.id,
        body: parsed.data.body,
        updatedAt: updated.updatedAt.toISOString(),
        mentions,
      },
    };
  } catch (error) {
    console.error("Failed to update candidate note", error);
    return { success: false, error: t("unableToUpdateNote") };
  }
}

/** Delete a note. The author or a workspace admin may; the deletion is audited. */
export async function deleteCandidateNote(input: {
  candidateId: string;
  workspaceId: string;
  noteId: string;
}): Promise<CandidateActionState> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const context = await getWorkspaceContext();
    const { organization: workspace, user } = context;
    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }
    await requireCandidatePermission("collab:write", input.candidateId);

    const [existing] = await db
      .select({ id: candidateNotes.id, authorId: candidateNotes.authorId })
      .from(candidateNotes)
      .where(
        and(
          eq(candidateNotes.id, input.noteId),
          eq(candidateNotes.candidateId, input.candidateId),
          eq(candidateNotes.workspaceId, workspace.id),
        ),
      )
      .limit(1);
    if (!existing) return { success: false, error: t("noteNotFound") };
    if (!mayModifyNote(context, existing.authorId)) {
      return { success: false, error: t("noteNotYours") };
    }

    await db.delete(candidateNotes).where(eq(candidateNotes.id, existing.id));

    await logAuditEvent({
      workspaceId: workspace.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "candidate.note_deleted",
      resourceType: "candidate_note",
      resourceId: existing.id,
      severity: "warning",
      metadata: { candidateId: input.candidateId, byAuthor: existing.authorId === user.id },
    });

    revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    return { success: true };
  } catch (error) {
    console.error("Failed to delete candidate note", error);
    return { success: false, error: t("unableToDeleteNote") };
  }
}

const createReferralInputSchema = z
  .object({
    jobId: z.string().trim().min(1).nullable().optional(),
    referredById: z.string().trim().min(1).optional(),
    note: z.string().trim().max(2000).optional(),
    featured: z.boolean().optional(),
  })
  .optional();

const createCandidateSchema = z.object({
  firstName: z.string().trim().min(1, "firstNameRequired"),
  lastName: z.string().trim().min(1, "lastNameRequired"),
  email: z.string().trim().email("invalidEmail"),
  phone: optionalText,
  address: optionalText,
  headline: optionalText,
  linkedinUrl: optionalHttpUrl,
  githubUrl: optionalHttpUrl,
  websiteUrl: optionalHttpUrl,
  referral: createReferralInputSchema,
});

/**
 * Dashboard "Add candidate" entry point. Gated on candidates:edit — a
 * superset of collab:write, so any inline referral this creates never needs
 * the "attribute to someone else" / "featured" escalation checks that
 * referCandidate has to apply on its lower collab:write floor.
 */
export async function createCandidate(input: {
  workspaceId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  address?: string;
  headline?: string;
  linkedinUrl?: string;
  githubUrl?: string;
  websiteUrl?: string;
  referral?: {
    jobId?: string | null;
    referredById?: string;
    note?: string;
    featured?: boolean;
  };
}): Promise<{ success: boolean; error?: string; candidateId?: string }> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const parsed = createCandidateSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: await issueMessage(parsed.error.issues[0]?.message, "invalidCandidate"),
      };
    }

    const { organization: workspace, user } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }

    await requirePermission("candidates:edit");

    const referral = parsed.data.referral;
    if (referral?.jobId) {
      await requireJobPermission("candidates:edit", referral.jobId);
    }

    const referredById = referral?.referredById ?? user.id;
    if (referral && referredById !== user.id) {
      const [member] = await db
        .select({ userId: authMembers.userId })
        .from(authMembers)
        .where(
          and(
            eq(authMembers.organizationId, workspace.id),
            eq(authMembers.userId, referredById),
            eq(authMembers.status, "active"),
          ),
        )
        .limit(1);
      if (!member) {
        return {
          success: false,
          error: t("referrerNotActive"),
        };
      }
    }

    const email = parsed.data.email.trim().toLowerCase();

    const result = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: candidates.id })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, workspace.id),
            sql`lower(${candidates.email}) = ${email}`,
          ),
        )
        .limit(1);
      if (existing) {
        return { error: t("candidateEmailExists") } as const;
      }

      const [created] = await tx
        .insert(candidates)
        .values({
          workspaceId: workspace.id,
          firstName: parsed.data.firstName,
          lastName: parsed.data.lastName,
          email,
          phone: parsed.data.phone,
          address: parsed.data.address,
          headline: parsed.data.headline,
          linkedinUrl: parsed.data.linkedinUrl,
          githubUrl: parsed.data.githubUrl,
          websiteUrl: parsed.data.websiteUrl,
        })
        .returning();
      if (!created) throw new Error("Candidate could not be created.");

      const candidateEvent = await persistDomainEvent(tx, {
        name: "candidate.created",
        workspaceId: workspace.id,
        actorId: user.id,
        aggregateType: "candidate",
        aggregateId: created.id,
        payload: { candidate: serializeCandidate(created) },
      });

      let referralResult:
        | Awaited<ReturnType<typeof createReferralRecord>>
        | undefined;
      if (referral) {
        referralResult = await createReferralRecord(tx, {
          workspaceId: workspace.id,
          candidateId: created.id,
          jobId: referral.jobId ?? null,
          referredById,
          createdById: user.id,
          note: referral.note,
          featured: referral.featured,
        });
      }

      return { candidate: created, candidateEvent, referralResult } as const;
    });

    if ("error" in result) {
      return { success: false, error: result.error };
    }

    const { candidate, candidateEvent, referralResult } = result;

    await publishPersistedDomainEvents([candidateEvent]);
    await emitWebhookEvent(
      workspace.id,
      "candidate.created",
      { candidate: serializeCandidate(candidate), eventId: candidateEvent.eventId },
      { skipDomainEvent: true, actorId: user.id, eventId: candidateEvent.eventId },
    );
    await logAuditEvent({
      workspaceId: workspace.id,
      actorId: user.id,
      actorEmail: user.email,
      action: "candidate.created",
      resourceType: "candidate",
      resourceId: candidate.id,
      severity: "info",
      metadata: { via: "dashboard" },
    });

    if (referralResult && "referral" in referralResult) {
      await publishPersistedDomainEvents([referralResult.event]);
      await emitWebhookEvent(
        workspace.id,
        "candidate.referred",
        { referral: serializeCandidateReferral(referralResult.referral), eventId: referralResult.event.eventId },
        { skipDomainEvent: true, actorId: user.id, eventId: referralResult.event.eventId },
      );
      await logAuditEvent({
        workspaceId: workspace.id,
        actorId: user.id,
        actorEmail: user.email,
        action: "candidate.referred",
        resourceType: "candidate",
        resourceId: candidate.id,
        severity: "info",
        metadata: { referralId: referralResult.referral.id, via: "dashboard" },
      });
    }

    revalidatePath("/dashboard/candidates");
    return { success: true, candidateId: candidate.id };
  } catch (error) {
    if (isCandidateEmailConflict(error)) {
      return {
        success: false,
        error: t("candidateEmailExists"),
      };
    }
    console.error("Failed to create candidate", error);
    return { success: false, error: t("unableToCreateCandidate") };
  }
}

export async function updateCandidateProfile(input: {
  candidateId: string;
  workspaceId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string;
  linkedinUrl: string;
  githubUrl: string;
  websiteUrl: string;
  avatarUrl: string;
  headline: string;
  summary: string;
  experienceEntries?: CandidateExperienceEntry[];
}): Promise<{ success: boolean; error?: string }> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const parsed = candidateUpdateSchema.safeParse(input);

    if (!parsed.success) {
      return {
        success: false,
        error: await issueMessage(parsed.error.issues[0]?.message, "invalidCandidateProfile"),
      };
    }

    const { organization: workspace, user } = await getWorkspaceContext();

    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }

    await requireCandidatePermission("candidates:edit", input.candidateId);

    const newEmail = parsed.data.email.trim().toLowerCase();

    const result = await db.transaction(async (tx) => {
      const [existingEmail] = await tx
        .select({ id: candidates.id })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, input.workspaceId),
            sql`lower(${candidates.email}) = ${newEmail}`,
            ne(candidates.id, input.candidateId),
            isNull(candidates.deletedAt),
          ),
        )
        .limit(1);

      if (existingEmail) {
        return { error: t("candidateEmailExists") } as const;
      }

      const [row] = await tx
        .update(candidates)
        .set({
          firstName: parsed.data.firstName,
          lastName: parsed.data.lastName,
          email: newEmail,
          phone: parsed.data.phone,
          address: parsed.data.address,
          linkedinUrl: parsed.data.linkedinUrl,
          githubUrl: parsed.data.githubUrl,
          websiteUrl: parsed.data.websiteUrl,
          avatarUrl: parsed.data.avatarUrl,
          headline: parsed.data.headline,
          summary: parsed.data.summary,
          experienceEntries: parsed.data.experienceEntries,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(candidates.id, input.candidateId),
            eq(candidates.workspaceId, input.workspaceId),
          ),
        )
        .returning({ id: candidates.id });

      if (!row) {
        return { error: t("candidateNotFound") } as const;
      }

      await tx.insert(activityEvents).values({
        workspaceId: input.workspaceId,
        actorId: user.id,
        entityType: "candidate",
        entityId: input.candidateId,
        type: "candidate.updated",
        metadata: {
          candidateName: `${parsed.data.firstName} ${parsed.data.lastName}`,
        },
      });

      return { candidate: row } as const;
    });

    if ("error" in result && result.error) {
      return { success: false, error: result.error };
    }

    revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    revalidatePath("/dashboard/candidates");

    return { success: true };
  } catch (error) {
    emailLog.error(error, "Failed to update candidate profile");
    return { success: false, error: t("unableToUpdateCandidate") };
  }
}

export async function updateCandidateAvatarAction(input: {
  candidateId: string;
  workspaceId: string;
  avatarUrl: string | null;
}): Promise<{ success: boolean; error?: string }> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const { organization: workspace } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }

    await requireCandidatePermission("candidates:edit", input.candidateId);

    const [candidate] = await db
      .update(candidates)
      .set({
        avatarUrl: input.avatarUrl,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(candidates.id, input.candidateId),
          eq(candidates.workspaceId, input.workspaceId),
        ),
      )
      .returning({ id: candidates.id });

    if (!candidate) {
      return { success: false, error: t("candidateNotFound") };
    }

    revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    return { success: true };
  } catch (error) {
    console.error("Failed to update candidate avatar", error);
    return { success: false, error: t("unableToUpdateAvatar") };
  }
}

const candidateFileHashColumns = {
  id: candidateFiles.id,
  fileName: candidateFiles.fileName,
  fileUrl: candidateFiles.fileUrl,
  fileType: candidateFiles.fileType,
  fileSize: candidateFiles.fileSize,
  contentHash: candidateFiles.contentHash,
  parsedSummary: candidateFiles.parsedSummary,
  parsedSkills: candidateFiles.parsedSkills,
  parsedEducation: candidateFiles.parsedEducation,
  parsedExperienceYears: candidateFiles.parsedExperienceYears,
  parsedAt: candidateFiles.parsedAt,
  createdAt: candidateFiles.createdAt,
};

/** Newest file of this candidate with the same content hash, if any. */
async function findCandidateFileByHash(
  executor: Pick<typeof db, "select">,
  workspaceId: string,
  candidateId: string,
  contentHash: string,
) {
  const [existing] = await executor
    .select(candidateFileHashColumns)
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.workspaceId, workspaceId),
        eq(candidateFiles.candidateId, candidateId),
        eq(candidateFiles.contentHash, contentHash.toLowerCase()),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt))
    .limit(1);
  return existing ?? null;
}

function toAttachedFile(
  row: {
    id: string;
    fileName: string;
    fileUrl: string;
    fileType: string | null;
    fileSize: number | null;
    contentHash: string | null;
    parsedSummary: string | null;
    parsedSkills: unknown;
    parsedEducation: string | null;
    parsedExperienceYears: number | null;
    parsedAt: Date | null;
    createdAt: Date;
  },
  uploadedByName: string,
) {
  return {
    ...row,
    parsedSkills: Array.isArray(row.parsedSkills) ? (row.parsedSkills as string[]) : [],
    parsedAt: row.parsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    uploadedByName,
  };
}

export async function attachCandidateFile(input: {
  candidateId: string;
  workspaceId: string;
  fileName: string;
  fileUrl: string;
  fileType: string;
  fileSize: number;
  contentHash?: string;
}): Promise<{
  success: boolean;
  error?: string;
  file?: {
    id: string;
    fileName: string;
    fileUrl: string;
    fileType: string | null;
    fileSize: number | null;
    contentHash: string | null;
    parsedSummary: string | null;
    parsedSkills: string[];
    parsedEducation: string | null;
    parsedExperienceYears: number | null;
    parsedAt: string | null;
    createdAt: string;
    uploadedByName: string;
  };
}> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const parsed = candidateFileSchema.safeParse(input);

    if (!parsed.success) {
      return {
        success: false,
        error: await issueMessage(parsed.error.issues[0]?.message, "invalidFile"),
      };
    }

    const { organization: workspace, user } = await getWorkspaceContext();

    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }

    await requireCandidatePermission("candidates:edit", input.candidateId);

    const key = resumeKeyFromUrl(parsed.data.fileUrl);
    if (!key || !isWorkspaceStorageKey(workspace.id, key, "resumes")) {
      return { success: false, error: t("fileUploadInvalid") };
    }

    const [candidateName] = await db
      .select({ firstName: candidates.firstName, lastName: candidates.lastName })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, input.candidateId),
          eq(candidates.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);

    // Dedupe BEFORE parsing: a file we already hold (same content hash) must
    // not be extracted or sent to the AI again. The in-transaction check below
    // still guards the concurrent-upload race.
    if (parsed.data.contentHash) {
      const duplicate = await findCandidateFileByHash(
        db,
        input.workspaceId,
        input.candidateId,
        parsed.data.contentHash,
      );
      if (duplicate) {
        return {
          success: true,
          file: toAttachedFile(duplicate, user.name),
        };
      }
    }

    const parsedDetails = await parseCandidateFileDetails({
      workspaceId: input.workspaceId,
      fileUrl: parsed.data.fileUrl,
      fileName: parsed.data.fileName,
      fileType: parsed.data.fileType,
      fileSize: parsed.data.fileSize,
      identity: {
        firstName: candidateName?.firstName ?? null,
        lastName: candidateName?.lastName ?? null,
      },
    });
    const parsedAt = hasParsedResumeDetails(parsedDetails) ? new Date() : null;

    const result = await db.transaction(async (tx) => {
      const [candidate] = await tx
        .select({ id: candidates.id })
        .from(candidates)
        .where(
          and(
            eq(candidates.id, input.candidateId),
            eq(candidates.workspaceId, input.workspaceId),
          ),
        )
        .limit(1);

      if (!candidate) {
        return { success: false, error: t("candidateNotFound") };
      }

      if (parsed.data.contentHash) {
        const existing = await findCandidateFileByHash(
          tx,
          input.workspaceId,
          input.candidateId,
          parsed.data.contentHash,
        );
        if (existing) {
          return { success: true, file: toAttachedFile(existing, user.name) };
        }
      }

      const [file] = await tx
        .insert(candidateFiles)
        .values({
          workspaceId: input.workspaceId,
          candidateId: input.candidateId,
          fileName: parsed.data.fileName,
          fileUrl: parsed.data.fileUrl,
          fileType: parsed.data.fileType,
          fileSize: parsed.data.fileSize,
          contentHash: parsed.data.contentHash?.toLowerCase() ?? null,
          parsedSummary: parsedDetails.summary,
          parsedSkills: parsedDetails.skills,
          parsedEducation: parsedDetails.education,
          parsedExperienceYears: parsedDetails.experienceYears,
          parsedExperience: parsedDetails.experience,
          parsedEducationItems: parsedDetails.educationItems,
          parsedAt,
          uploadedById: user.id,
        })
        .returning({
          id: candidateFiles.id,
          fileName: candidateFiles.fileName,
          fileUrl: candidateFiles.fileUrl,
          fileType: candidateFiles.fileType,
          fileSize: candidateFiles.fileSize,
          contentHash: candidateFiles.contentHash,
          parsedSummary: candidateFiles.parsedSummary,
          parsedSkills: candidateFiles.parsedSkills,
          parsedEducation: candidateFiles.parsedEducation,
          parsedExperienceYears: candidateFiles.parsedExperienceYears,
          parsedAt: candidateFiles.parsedAt,
          createdAt: candidateFiles.createdAt,
        });

      if (!file) {
        throw new Error("File could not be saved.");
      }

      await tx.insert(activityEvents).values({
        workspaceId: input.workspaceId,
        actorId: user.id,
        entityType: "candidate",
        entityId: input.candidateId,
        type: "file.uploaded",
        metadata: {
          fileName: parsed.data.fileName,
          fileUrl: parsed.data.fileUrl,
        },
      });

      return {
        success: true,
        file: {
          ...file,
          parsedSkills: Array.isArray(file.parsedSkills)
            ? file.parsedSkills
            : [],
          parsedAt: file.parsedAt?.toISOString() ?? null,
          createdAt: file.createdAt.toISOString(),
          uploadedByName: user.name,
        },
      };
    });

    if (result.success) {
      revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    }

    return result;
  } catch (error) {
    const message = t("unableToUploadFile");

    console.error("Failed to attach candidate file", error);

    return { success: false, error: message };
  }
}

async function assertCandidate(candidateId: string, workspaceId: string) {
  const [candidate] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  return Boolean(candidate);
}

// ── Scorecards (structured evaluations) ──
const scorecardSchema = z.object({
  candidateId: z.string().min(1),
  workspaceId: z.string().min(1),
  applicationId: z.string().uuid(),
  stageId: z.string().uuid().nullable().optional(),
  rating: z.enum(["strong", "mixed", "weak"]),
  comment: z.string().max(5000).optional(),
  criteria: scorecardCreateSchema.shape.criteria,
});

export async function createScorecard(input: {
  candidateId: string;
  workspaceId: string;
  applicationId: string;
  stageId?: string | null;
  rating: "strong" | "mixed" | "weak";
  comment?: string;
  criteria?: { label: string; score?: number }[];
}): Promise<{ success: boolean; error?: string }> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = scorecardSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidEvaluation"),
    };
  }
  const { organization: workspace, user } = await getWorkspaceContext();
  if (workspace.id !== input.workspaceId) {
    return { success: false, error: t("workspaceAccessDenied") };
  }
  try {
    // Permission and scope errors carry their own message; show it instead of
    // a generic failure.
    await requireCandidatePermission("collab:write", input.candidateId);
    await requireApplicationPermission("collab:write", parsed.data.applicationId);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : t("unableToSaveEvaluation"),
    };
  }
  try {
    // Same writer as the REST API, so stage rules and criteria stay in one place.
    await createScorecardForApi({
      workspaceId: workspace.id,
      actorUserId: user.id,
      values: {
        candidateId: parsed.data.candidateId,
        applicationId: parsed.data.applicationId,
        stageId: parsed.data.stageId ?? null,
        rating: parsed.data.rating,
        comment: parsed.data.comment,
        criteria: parsed.data.criteria,
      },
    });
    revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) {
      return { success: false, error: error.message };
    }
    emailLog.error({ err: error }, "Unable to save scorecard");
    return {
      success: false,
      error: t("unableToSaveEvaluation"),
    };
  }
}

// ── Candidate tags ──
const tagSchema = z.object({
  candidateId: z.string().min(1),
  workspaceId: z.string().min(1),
  label: z.string().trim().min(1).max(40),
});

export async function addCandidateTag(input: {
  candidateId: string;
  workspaceId: string;
  label: string;
}): Promise<{ success: boolean; error?: string }> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const parsed = tagSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: await issueMessage(parsed.error.issues[0]?.message, "invalidTag"),
      };
    }
    const { organization: workspace, user } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }
    await requireCandidatePermission("candidates:edit", input.candidateId);
    if (!(await assertCandidate(input.candidateId, input.workspaceId))) {
      return { success: false, error: t("candidateNotFound") };
    }
    await db
      .insert(candidateTags)
      .values({
        workspaceId: input.workspaceId,
        candidateId: input.candidateId,
        label: parsed.data.label,
        createdById: user.id,
      })
      .onConflictDoNothing();
    revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    return { success: true };
  } catch {
    return {
      success: false,
      error: t("unableToAddTag"),
    };
  }
}

export async function removeCandidateTag(input: {
  tagId: string;
  candidateId: string;
  workspaceId: string;
}): Promise<{ success: boolean; error?: string }> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const { organization: workspace } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }
    await requireCandidatePermission("candidates:edit", input.candidateId);
    // Match the tag to the candidate the caller was checked against. Without
    // the candidate predicate, a caller scoped to one candidate could delete a
    // tag on a candidate outside their scope.
    await db
      .delete(candidateTags)
      .where(
        and(
          eq(candidateTags.id, input.tagId),
          eq(candidateTags.workspaceId, input.workspaceId),
          eq(candidateTags.candidateId, input.candidateId),
        ),
      );
    revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    return { success: true };
  } catch {
    return {
      success: false,
      error: t("unableToRemoveTag"),
    };
  }
}

// ── Candidate messages (email via Resend) ──
function messageSchema(attachments: ReturnType<typeof composerAttachmentsSchema>) {
  return z.object({
    candidateId: z.string().min(1),
    workspaceId: z.string().min(1),
    toEmail: z.string().email(),
    subject: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(20000),
    html: z.string().max(500_000).optional(),
    attachments,
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
    threadId: z.string().uuid().nullable().optional(),
  });
}

const bulkEmailSchema = z.object({
  candidateIds: z.array(z.uuid()).min(1).max(50),
  subject: z.string().trim().min(1, "subjectRequired").max(300),
  body: z.string().trim().min(1, "messageBodyRequired").max(10_000),
});

/**
 * Send a (template-interpolated) email to up to 50 candidates. Subject/body
 * may contain {{variables}}; they are filled per candidate server-side.
 * Sequential sends , Resend rate limits , each recorded in candidate_messages.
 */
export async function sendBulkCandidateEmail(input: {
  candidateIds: string[];
  subject: string;
  body: string;
}): Promise<{
  success: boolean;
  error?: string;
  sent: number;
  failed: number;
}> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = bulkEmailSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidBulkEmail"),
      sent: 0,
      failed: 0,
    };
  }

  await requirePermission("collab:write");

  const { interpolateTemplate } =
    await import("@/features/email-templates/interpolate");
  const { organization: workspace, user } = await getWorkspaceContext();
  const actor = await resolveSearchActor();

  // Workspace-scoped fetch , ids from the client are never trusted directly.
  // Candidates outside the caller's scope are dropped here, so they are never
  // emailed and never reveal a name or address in the result.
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
        eq(candidates.workspaceId, workspace.id),
        inArray(candidates.id, parsed.data.candidateIds),
        candidateScopeSql(actor, candidates.id),
      ),
    );

  if (rows.length === 0) {
    return {
      success: false,
      error: t("noMatchingCandidates"),
      sent: 0,
      failed: 0,
    };
  }

  // Latest application per candidate , job title for {{job_title}}, and the
  // application id for inbound reply routing.
  const jobTitleRows = await db
    .select({
      applicationId: applications.id,
      candidateId: applications.candidateId,
      jobTitle: jobs.title,
      appliedAt: applications.appliedAt,
    })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, applications.jobId),
        jobScopeSql(actor),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, workspace.id),
        inArray(
          applications.candidateId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(desc(applications.appliedAt));
  const jobTitleByCandidate = new Map<string, string>();
  const latestApplicationByCandidate = new Map<string, string>();
  for (const row of jobTitleRows) {
    if (!jobTitleByCandidate.has(row.candidateId)) {
      jobTitleByCandidate.set(row.candidateId, row.jobTitle);
      latestApplicationByCandidate.set(row.candidateId, row.applicationId);
    }
  }

  const canonicalEnabled = await isMailUnificationEnabled(workspace.id);
  const sender = canonicalEnabled
    ? null
    : await getWorkspaceEmailSender(workspace.id);
  if (!sender && !canonicalEnabled) {
    return {
      success: false,
      error:
        t("emailNotConfigured"),
      sent: 0,
      failed: 0,
    };
  }
  let sent = 0;
  let failed = 0;

  for (const candidate of rows) {
    // Sample candidates use a reserved domain that cannot receive mail. They are
    // skipped here, so they are neither sent nor reported as failures.
    if (isSampleEmailAddress(candidate.email)) continue;
    const values = {
      candidate_first_name: candidate.firstName,
      candidate_last_name: candidate.lastName,
      candidate_full_name: `${candidate.firstName} ${candidate.lastName}`,
      job_title: jobTitleByCandidate.get(candidate.id) ?? "",
      company_name: workspace.name,
      sender_name: user.name,
    };
    const subject = interpolateTemplate(parsed.data.subject, values);
    const body = interpolateTemplate(parsed.data.body, values);
    const applicationId = latestApplicationByCandidate.get(candidate.id);
    const replyTo = applicationId
      ? await getInboundReplyTo(workspace.id, applicationId)
      : undefined;
    const messageId = `<${randomUUID()}@harly.local>`;

    let status: "sent" | "queued" | "failed" = "sent";
    if (canonicalEnabled) {
      try {
        await sendCanonicalEmail({
          workspaceId: workspace.id,
          idempotencyKey: `bulk-candidate:${candidate.id}:${subject}:${body}`,
          candidateId: candidate.id,
          applicationId: applicationId ?? null,
          toEmail: candidate.email,
          subject,
          textBody: body,
          replyTo,
        });
      } catch (sendError) {
        emailLog.error(
          {
            err: sendError,
            workspaceId: workspace.id,
            candidateId: candidate.id,
          },
          "bulk canonical email failed",
        );
        status = "failed";
      }
    } else if (sender) {
      try {
        await sender.send({
          to: candidate.email,
          subject,
          replyTo,
          messageId,
          react: createElement(
            "div",
            { style: { whiteSpace: "pre-wrap", fontFamily: "sans-serif" } },
            body,
          ),
        });
      } catch (sendError) {
        emailLog.error(
          {
            err: sendError,
            workspaceId: workspace.id,
            candidateId: candidate.id,
          },
          "bulk candidate email provider rejected message",
        );
        status = "failed";
      }
    }

    if (!canonicalEnabled)
      await insertCanonicalMessage({
        workspaceId: workspace.id,
        source: "provider",
        candidateId: candidate.id,
        applicationId: applicationId ?? null,
        participantEmail: candidate.email,
        subject,
        receivedAt: new Date(),
        messageId,
        direction: "outbound",
        fromEmail: process.env.EMAIL_FROM ?? "noreply@harly.local",
        toEmails: [candidate.email],
        textBody: body,
      });

    if (status === "failed") failed += 1;
    else sent += 1;
  }

  revalidatePath("/dashboard/candidates");
  return { success: true, sent, failed };
}

// ── AI email draft ──────────────────────────────────────────────────────────

const draftEmailSchema = z.object({
  candidateId: z.string().min(1),
  threadId: z.string().uuid().nullable().optional(),
  applicationId: z.string().uuid().nullable().optional(),
  type: z.enum(EMAIL_DRAFT_TYPES),
  additionalInstructions: z.string().trim().max(2000).nullable().optional(),
});

export type GenerateEmailDraftResult =
  | { ok: true; subject: string; body: string }
  | { ok: false; error: string; reason?: "not_configured" };

export async function generateEmailDraftAction(input: {
  candidateId: string;
  threadId?: string | null;
  applicationId?: string | null;
  type: EmailDraftType;
  additionalInstructions?: string | null;
}): Promise<GenerateEmailDraftResult> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = draftEmailSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: t("invalidInput") };
  }

  await requireCandidatePermission("collab:write", parsed.data.candidateId);
  const { organization: workspace, user } = await getWorkspaceContext();

  const { getWorkspaceAiConfig } = await import("@/lib/ai/config");
  const config = await getWorkspaceAiConfig(workspace.id);
  if (!config) {
    return {
      ok: false,
      error: t("aiDraftDisabled"),
      reason: "not_configured",
    };
  }

  // Load candidate + their most recent application context.
  const rows = await db
    .select({
      applicationId: applications.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      jobTitle: jobs.title,
      stageName: jobStages.name,
    })
    .from(candidates)
    .leftJoin(
      applications,
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.candidateId, candidates.id),
      ),
    )
    .leftJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(
      and(
        eq(candidates.workspaceId, workspace.id),
        eq(candidates.id, parsed.data.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .orderBy(desc(applications.appliedAt))
    .limit(20);

  let row: (typeof rows)[number] | undefined;
  const candidateRows = parsed.data.applicationId
    ? rows.filter(
        (candidate) => candidate.applicationId === parsed.data.applicationId,
      )
    : rows;
  for (const candidate of candidateRows) {
    if (!candidate.applicationId) {
      if (!parsed.data.applicationId) row = candidate;
      break;
    }
    try {
      await requireApplicationPermission(
        "collab:write",
        candidate.applicationId,
      );
      row = candidate;
      break;
    } catch {
      // Try the next application without revealing inaccessible job data.
    }
  }

  if (!row) {
    return { ok: false, error: t("candidateNotFound") };
  }

  // Also grab latest AI evaluation for context.
  const { aiEvaluations } = await import("@harly/db");
  const [evalRow] = row.applicationId
    ? await db
        .select({
          score: aiEvaluations.score,
          recommendation: aiEvaluations.recommendation,
          summary: aiEvaluations.summary,
        })
        .from(aiEvaluations)
        .where(
          and(
            eq(aiEvaluations.workspaceId, workspace.id),
            eq(aiEvaluations.applicationId, row.applicationId),
          ),
        )
        .orderBy(desc(aiEvaluations.updatedAt))
        .limit(1)
    : [];

  let threadSubject: string | null = null;
  let threadContext: Array<{
    direction: "inbound" | "outbound";
    fromEmail: string;
    toEmails: string[];
    body: string;
    receivedAt: string;
    read: boolean;
  }> = [];
  if (parsed.data.threadId) {
    const [thread] = await db
      .select({
        id: mailThreads.id,
        subject: mailThreads.subject,
        candidateId: mailThreads.candidateId,
        applicationId: mailThreads.applicationId,
      })
      .from(mailThreads)
      .where(
        and(
          eq(mailThreads.id, parsed.data.threadId),
          eq(mailThreads.workspaceId, workspace.id),
        ),
      )
      .limit(1);
    if (!thread || thread.candidateId !== parsed.data.candidateId)
      return { ok: false, error: t("threadNotFound") };
    if (thread.applicationId && thread.applicationId !== row.applicationId) {
      return { ok: false, error: t("threadNotFound") };
    }
    threadSubject = thread.subject;
    const threadMessages = await db
      .select()
      .from(mailMessages)
      .where(
        and(
          eq(mailMessages.workspaceId, workspace.id),
          eq(mailMessages.threadId, thread.id),
          or(
            isNull(mailMessages.applicationId),
            row.applicationId
              ? eq(mailMessages.applicationId, row.applicationId)
              : undefined,
          ),
        ),
      )
      .orderBy(desc(mailMessages.receivedAt))
      .limit(50);
    threadContext = threadMessages.reverse().map((message) => ({
      direction: message.direction,
      fromEmail: message.fromEmail,
      toEmails: Array.isArray(message.toEmails)
        ? message.toEmails.filter(
            (value): value is string => typeof value === "string",
          )
        : [],
      body: message.textBody,
      receivedAt: message.receivedAt.toISOString(),
      read: Boolean(message.readAt),
    }));
  }

  try {
    const { draftEmailWithAI } = await import("@/lib/ai/surfaces/draft-email");
    const draft = await draftEmailWithAI(config, {
      type: parsed.data.type,
      candidateName: `${row.firstName} ${row.lastName}`,
      jobTitle: row.jobTitle ?? "the role",
      companyName: workspace.name,
      senderName: user.name,
      aiScore: evalRow?.score ?? null,
      aiRecommendation: evalRow?.recommendation ?? null,
      aiEvaluationSummary: evalRow?.summary ?? null,
      additionalInstructions: parsed.data.additionalInstructions ?? null,
      threadSubject,
      messages: threadContext,
      latestInboundIntentHint: threadContext.some(
        (message) => message.direction === "inbound",
      )
        ? "available"
        : null,
    });
    return { ok: true, subject: draft.subject, body: draft.body };
  } catch (error) {
    if (isAiAnonymizationBlockedError(error)) {
      return { ok: false, error: error.message };
    }
    console.error("Email draft AI failed", error);
    return {
      ok: false,
      error: t("draftGenerationFailed"),
    };
  }
}

export async function sendCandidateMessage(input: {
  candidateId: string;
  workspaceId: string;
  toEmail: string;
  subject: string;
  body: string;
  html?: string;
  attachments?: Array<{
    filename: string;
    contentType: string;
    base64: string;
  }>;
  threadId?: string | null;
}): Promise<{ success: boolean; error?: string; delivered?: boolean }> {
  const t = await getTranslations("server.candidates.actions");
  try {
    const parsed = messageSchema(composerAttachmentsSchema(await getTranslations("server.mailbox"))).safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: await issueMessage(parsed.error.issues[0]?.message, "invalidMessage"),
      };
    }
    const { organization: workspace } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }
    await requireCandidatePermission("collab:write", input.candidateId);
    if (!(await assertCandidate(input.candidateId, input.workspaceId))) {
      return { success: false, error: t("candidateNotFound") };
    }

    // Latest application for this candidate , used to route inbound replies
    // back to the right thread via a Reply-To token, when inbound is on.
    const [latestApplication] = await db
      .select({ id: applications.id })
      .from(applications)
      .innerJoin(
        jobs,
        and(
          eq(jobs.id, applications.jobId),
          eq(jobs.workspaceId, input.workspaceId),
          isNull(jobs.deletedAt),
        ),
      )
      .where(
        and(
          eq(applications.workspaceId, input.workspaceId),
          eq(applications.candidateId, input.candidateId),
        ),
      )
      .orderBy(desc(applications.appliedAt))
      .limit(1);
    const explicitThread = parsed.data.threadId
      ? (
          await db
            .select({
              id: mailThreads.id,
              candidateId: mailThreads.candidateId,
              applicationId: mailThreads.applicationId,
            })
            .from(mailThreads)
            .where(
              and(
                eq(mailThreads.id, parsed.data.threadId),
                eq(mailThreads.workspaceId, input.workspaceId),
              ),
            )
            .limit(1)
        )[0]
      : null;
    if (
      parsed.data.threadId &&
      (!explicitThread || explicitThread.candidateId !== input.candidateId)
    ) {
      return { success: false, error: t("threadNotFound") };
    }
    const replyTo = latestApplication
      ? await getInboundReplyTo(workspace.id, latestApplication.id)
      : undefined;
    if (await isMailUnificationEnabled(input.workspaceId)) {
      const canonical = await sendCanonicalEmail({
        workspaceId: input.workspaceId,
        idempotencyKey:
          parsed.data.idempotencyKey ??
          `candidate-message:${input.candidateId}:${parsed.data.subject}:${parsed.data.body}`,
        candidateId: input.candidateId,
        applicationId:
          explicitThread?.applicationId ?? latestApplication?.id ?? null,
        threadId: explicitThread?.id ?? null,
        toEmail: parsed.data.toEmail,
        subject: parsed.data.subject,
        textBody: parsed.data.body,
        htmlBody: parsed.data.html ?? null,
        replyTo,
        attachments: (
          decodeComposerAttachments(parsed.data.attachments) ?? []
        ).map((attachment) => ({
          filename: attachment.filename,
          contentType: attachment.contentType ?? "application/octet-stream",
          content: attachment.content!,
        })),
      });
      revalidatePath(`/dashboard/candidates/${input.candidateId}`);
      revalidatePath("/dashboard/candidates");
      revalidatePath("/dashboard/inbox");
      return {
        success: true,
        delivered: canonical.delivered,
        ...(canonical.legacyWriteWarning
          ? { error: canonical.legacyWriteWarning }
          : {}),
      };
    }
    const messageId = `<${randomUUID()}@harly.local>`;

    // Send via the workspace's configured provider (or platform default);
    // otherwise persist as queued.
    const sender = await getWorkspaceEmailSender(workspace.id);
    let status: "sent" | "queued" | "failed" = sender ? "sent" : "queued";
    if (sender) {
      try {
        await sender.send({
          to: parsed.data.toEmail,
          subject: parsed.data.subject,
          replyTo,
          messageId,
          react: richBodyReact(parsed.data.body, parsed.data.html),
          attachments: decodeComposerAttachments(parsed.data.attachments),
        });
      } catch (sendError) {
        emailLog.error(
          {
            err: sendError,
            workspaceId: workspace.id,
            candidateId: input.candidateId,
          },
          "candidate email provider rejected message",
        );
        status = "failed";
      }
    }

    await insertCanonicalMessage({
      workspaceId: input.workspaceId,
      source: "provider",
      candidateId: input.candidateId,
      applicationId: latestApplication?.id ?? null,
      participantEmail: parsed.data.toEmail,
      subject: parsed.data.subject,
      receivedAt: new Date(),
      messageId,
      direction: "outbound",
      fromEmail: process.env.EMAIL_FROM ?? "noreply@harly.local",
      toEmails: [parsed.data.toEmail],
      textBody: parsed.data.body,
    });
    revalidatePath(`/dashboard/candidates/${input.candidateId}`);

    if (status === "failed") {
      return {
        success: false,
        error: t("emailFailedToSend"),
        delivered: false,
      };
    }
    return { success: true, delivered: status === "sent" };
  } catch (error) {
    emailLog.error(
      error,
      "candidate email action failed before delivery completed",
    );
    return {
      success: false,
      error: t("unableToSendMessage"),
    };
  }
}

// ── Candidate deletion lifecycle ──

const candidateIdsSchema = z.array(z.string().min(1)).min(1).max(200);

/** Move a candidate to trash. Does not enqueue a durable purge job. */
export async function trashCandidateAction(
  candidateId: string,
): Promise<CandidateActionState> {
  await requireCandidatePermission("candidates:delete", candidateId);
  const { user, organization } = await getWorkspaceContext();
  const result = await trashCandidate(candidateId);

  if (!result.ok) {
    return { success: false, error: result.error };
  }

  await logAuditEvent({
    workspaceId: organization.id,
    actorId: user.id,
    actorEmail: user.email,
    action: "candidate.trashed",
    resourceType: "candidate",
    resourceId: candidateId,
    severity: "warning",
  });

  revalidatePath("/dashboard/candidates");
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  revalidatePath("/dashboard/pipeline");
  revalidatePath("/dashboard");
  return { success: true };
}

/** Move multiple candidates to trash. Does not enqueue durable purge jobs. */
export async function bulkTrashCandidatesAction(
  candidateIds: string[],
): Promise<CandidateActionState & { count?: number; skipped?: number }> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = candidateIdsSchema.safeParse(candidateIds);
  if (!parsed.success) {
    return { success: false, error: t("invalidSelection") };
  }

  await requirePermission("candidates:delete");
  const { user, organization } = await getWorkspaceContext();
  const result = await trashCandidates(parsed.data);

  // One audit entry per candidate, like the single-candidate path.
  await Promise.all(
    result.ids.map((candidateId) =>
      logAuditEvent({
        workspaceId: organization.id,
        actorId: user.id,
        actorEmail: user.email,
        action: "candidate.trashed",
        resourceType: "candidate",
        resourceId: candidateId,
        severity: "warning",
        metadata: { bulk: true },
      }),
    ),
  );

  revalidatePath("/dashboard/candidates");
  revalidatePath("/dashboard/pipeline");
  revalidatePath("/dashboard");
  // Out of scope, already trashed or hired candidates are left alone.
  return { success: true, count: result.count, skipped: parsed.data.length - result.count };
}

/** Restore a candidate out of the trash. */
export async function restoreCandidateAction(
  candidateId: string,
): Promise<CandidateActionState> {
  await requireCandidatePermission("candidates:delete", candidateId);
  const { user, organization } = await getWorkspaceContext();
  const result = await restoreCandidate(candidateId);

  if (!result.ok) {
    return { success: false, error: result.error };
  }

  await logAuditEvent({
    workspaceId: organization.id,
    actorId: user.id,
    actorEmail: user.email,
    action: "candidate.restored",
    resourceType: "candidate",
    resourceId: candidateId,
    severity: "info",
  });

  revalidatePath("/dashboard/candidates");
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  revalidatePath("/dashboard/pipeline");
  revalidatePath("/dashboard");
  return { success: true };
}

/** Permanently delete a trashed candidate and all related records. */
export async function permanentlyDeleteCandidateAction(
  candidateId: string,
): Promise<CandidateActionState> {
  const t = await getTranslations("server.candidates.actions");
  await requireCandidatePermission("candidates:delete", candidateId);
  const { organization, user } = await getWorkspaceContext();
  const job = await enqueueCandidateDeletionJob({
    workspaceId: organization.id,
    candidateId,
    requestedBy: user.email,
    requeueCompleted: true,
  });
  if (!job)
    return { success: false, error: t("deletionQueueFailed") };
  if (["processing", "blocked", "dead_letter"].includes(job.status)) {
    return {
      success: false,
      error: t("deletionInProgressOrBlocked"),
    };
  }
  const claimed = await startCandidateDeletionJob(job.id, `trash:${user.id}`);
  if (!claimed) {
    return {
      success: false,
      error: t("deletionInProgress"),
    };
  }
  const result = await permanentlyDeleteCandidate(candidateId, user.email);

  if (!result.ok) {
    if ("legalHold" in result && result.legalHold)
      await markCandidateDeletionBlocked(
        job.id,
        result.error,
        `trash:${user.id}`,
      );
    else
      await markCandidateDeletionFailed(
        job.id,
        result.error,
        `trash:${user.id}`,
      );
    return { success: false, error: result.error };
  }
  await markCandidateDeletionCompleted(
    job.id,
    result.stats,
    `trash:${user.id}`,
  );

  await logAuditEvent({
    workspaceId: organization.id,
    actorId: user.id,
    actorEmail: user.email,
    action: "candidate.deleted",
    resourceType: "candidate",
    resourceId: candidateId,
    severity: "critical",
  });

  revalidatePath("/dashboard/candidates");
  revalidatePath("/dashboard/pipeline");
  revalidatePath("/dashboard");
  return { success: true };
}

/** Replays a blocked/failed candidate purge after an operator fixes its cause. */
export async function requeueCandidateDeletionJobAction(
  jobId: string,
): Promise<CandidateActionState> {
  const t = await getTranslations("server.candidates.actions");
  await requirePermission("candidates:delete");
  const { organization, user } = await getWorkspaceContext();
  const job = await requeueCandidateDeletionJob({
    workspaceId: organization.id,
    jobId,
    requestedBy: user.email,
  });
  if (!job) {
    return {
      success: false,
      error: t("deletionNotRetryable"),
    };
  }
  revalidatePath("/dashboard/candidates");
  revalidatePath("/settings/legal");
  return { success: true };
}

// ── AI scorecard assists ──

export type RefineScorecardResult =
  | { ok: true; refined: string }
  | { ok: false; error: string; reason?: "not_configured" };

const refineScorecardSchema = z.object({
  comment: z.string().trim().min(1, "commentRequired").max(6000),
  candidateId: z.string().min(1),
});

/** Improve grammar/clarity/formatting of an interviewer's scorecard comment. */
export async function refineScorecardTextAction(input: {
  comment: string;
  candidateId: string;
}): Promise<RefineScorecardResult> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = refineScorecardSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidInput"),
    };
  }

  await requireCandidatePermission("collab:write", parsed.data.candidateId);
  const { organization: workspace } = await getWorkspaceContext();

  const config = await getWorkspaceAiConfig(workspace.id);
  if (!config) {
    return {
      ok: false,
      error: t("refineAiDisabled"),
      reason: "not_configured",
    };
  }

  const job = await getLatestAuthorizedJobForCandidate(
    workspace.id,
    parsed.data.candidateId,
  );
  if (!job) return { ok: false, error: t("noAuthorizedJob") };

  try {
    const { refineScorecardTextWithAI } =
      await import("@/lib/ai/surfaces/refine-scorecard");
    const result = await refineScorecardTextWithAI(config, {
      comment: parsed.data.comment,
      jobTitle: job.title,
    });
    return { ok: true, refined: result.refined };
  } catch (error) {
    if (isAiAnonymizationBlockedError(error)) {
      return { ok: false, error: error.message };
    }
    console.error("Scorecard refine AI failed", error);
    return { ok: false, error: t("refinementFailed") };
  }
}

export type ScorecardAttribute = { label: string; whatGoodLooksLike: string };

export type SuggestScorecardAttributesResult =
  | { ok: true; attributes: ScorecardAttribute[] }
  | { ok: false; error: string; reason?: "not_configured" };

const suggestAttributesSchema = z.object({
  candidateId: z.string().min(1),
  existingAttributes: z.array(z.string()).max(20).optional(),
});

/** Suggest role-specific evaluation attributes for a scorecard. */
export async function suggestScorecardAttributesAction(input: {
  candidateId: string;
  existingAttributes?: string[];
}): Promise<SuggestScorecardAttributesResult> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = suggestAttributesSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidInput"),
    };
  }

  await requireCandidatePermission("collab:write", parsed.data.candidateId);
  const { organization: workspace } = await getWorkspaceContext();

  const config = await getWorkspaceAiConfig(workspace.id);
  if (!config) {
    return {
      ok: false,
      error: t("suggestAiDisabled"),
      reason: "not_configured",
    };
  }

  const job = await getLatestAuthorizedJobForCandidate(
    workspace.id,
    parsed.data.candidateId,
  );

  if (!job) {
    return { ok: false, error: t("noJobForCandidate") };
  }

  try {
    const { suggestScorecardAttributesWithAI } =
      await import("@/lib/ai/surfaces/suggest-scorecard-attributes");
    const attributes = await suggestScorecardAttributesWithAI(config, {
      jobTitle: job.title,
      description: job.description,
      requirements: job.requirements,
      existingAttributes: parsed.data.existingAttributes,
    });
    return { ok: true, attributes };
  } catch (error) {
    console.error("Scorecard attribute AI failed", error);
    return { ok: false, error: t("suggestionFailed") };
  }
}

/** Latest job context the current actor may access, or null. */
async function getLatestAuthorizedJobForCandidate(
  workspaceId: string,
  candidateId: string,
): Promise<{
  id: string;
  title: string;
  description: string;
  requirements: string | null;
} | null> {
  const rows = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      description: jobs.description,
      requirements: jobs.requirements,
    })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspaceId),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.candidateId, candidateId),
      ),
    )
    .orderBy(desc(applications.appliedAt))
    .limit(20);
  for (const row of rows) {
    try {
      await requireJobPermission("collab:write", row.id);
      return row;
    } catch {
      // Continue without revealing which inaccessible job was skipped.
    }
  }
  return null;
}
