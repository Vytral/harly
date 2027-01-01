"use server";

import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { loadScoreFacts } from "@/features/evaluations/score-facts";
import { describeCoverage } from "@/lib/evaluation/score-facts";
import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { MAX_HIRE_WITHOUT_OFFER_REASON_LENGTH } from "@/features/applications/next-steps";
import { getTranslations } from "@/i18n/server";

import { db } from "@harly/db";
import { recordSkippedBulkEmail } from "@/features/comms/log-skipped";
import { notify } from "@/features/comms/notify";
import type { PersistedDomainEvent } from "@/server/events/emit";
import { persistNoteAddedEvent, persistTagEvent, publishRecordEvents } from "@/server/events/record-events";
import {
  activityEvents,
  applications,
  candidates,
  candidateNotes,
  candidateTags,
  jobStages,
  jobs,
  member as authMembers,
  mailMessages,
  mailThreads,
  type CandidateExperienceEntry,
} from "@harly/db";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { verifyResumeUpload } from "@/features/applications/resume-upload";
import { isAiAnonymizationBlockedError } from "@/lib/ai/candidate-context";
import {
  composerAttachmentsSchema,
  decodeComposerAttachments,
} from "@/features/mailbox/compose-shared";
import { shareableEvaluationText } from "@/features/evaluations/shareable-text";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { candidateMentionRecipients } from "@/features/candidates/mention-visibility";
import { logAuditEvent } from "@/lib/audit-log";
import { getWorkspaceEmailSender } from "@/lib/email";
import { withDeliveryBudget } from "@/lib/email/delivery-budget";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import {
  canonicalSendFailureMessage,
  deliveryConflictMessage,
  isMailDeliveryConflictError,
} from "@/lib/mail/delivery-state";
import {
  sendCanonicalEmail,
  SampleRecipientError,
  SuppressedRecipientError,
} from "@/lib/mail/send-canonical-email";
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
import { findUnavailableVariables } from "@/features/email-templates/interpolate";
import { prepareBulkEmail } from "./bulk-email";
import { serializeCandidate } from "./service";
import { EMAIL_DRAFT_TYPES, type EmailDraftType } from "./email-draft-types";
import { createScorecardForApi } from "@/features/scorecards/service";
import {
  MAX_SCORECARD_NOTE_LENGTH,
  type ScorecardEntry,
} from "@/features/evaluations/scorecard-entries";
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
import { MAX_BULK_APPLICATIONS } from "@/features/pipeline/bulk-limits";
import {
  rejectApplicationsSchema,
  rejectionDecisionSchema,
  type RejectApplicationsInput,
  type RejectionDecision,
} from "@/features/rejection-reasons/shared";
import { releaseHoldsOfRestored } from "@/features/scheduling/closed";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { rewriteSearchText } from "@/features/search/search-text";
import {
  permanentlyDeleteCandidate,
  restoreCandidate,
  trashCandidate,
  trashCandidates,
} from "./data";
import { parseCandidateFilter } from "@/features/filters/candidate-filter";
import { confirmRemovedByHand } from "./external-events";
import {
  listCandidateDirectory,
  type CandidateDirectoryFilters,
} from "./data";
import { toSafeCsv } from "@/lib/csv";
import {
  allowedResumeContentTypes,
  maxResumeFileSize,
} from "@/lib/storage-validation";
import { findCandidateFileByHash, recordCandidateFile } from "./record-file";
import { parseCandidateFileDetails } from "./resume-details";
import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { isCandidateEmailConflict } from "./create-candidate-errors";
import { createApplicationInTx } from "@/features/applications/create-application";
import { isWorkspaceStorageKey } from "@/lib/storage-validation";
import { createLogger } from "@/lib/logger";
import {
  MAX_ATTEMPTS,
  enqueueCandidateDeletionJob,
  markCandidateDeletionBlocked,
  markCandidateDeletionCompleted,
  markCandidateDeletionFailed,
  requeueCandidateDeletionJob,
  startCandidateDeletionJob,
} from "./deletion-jobs";
import { operationPermission } from "@/features/workspaces/operation-permissions";

const log = createLogger("candidate-actions");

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
  /** Only read for "hired": the reason to hire without an accepted offer. */
  hire: z
    .object({
      withoutOfferReason: z.string().trim().min(1).max(MAX_HIRE_WITHOUT_OFFER_REASON_LENGTH),
    })
    .optional(),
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
  mine: z.boolean().optional(),
  overSla: z.boolean().optional(),
  sort: z.enum(["recent", "oldest", "modified", "name"]).optional(),
  /** The directory's query string, for multi-value filters. */
  search: z.string().max(4000).optional(),
});

export async function exportCandidateDirectoryAction(input: CandidateDirectoryFilters & { search?: string }) {
  const t = await getTranslations("server.candidates.actions");
  const parsed = directoryExportSchema.safeParse(input);
  if (!parsed.success) return { success: false as const, error: t("invalidExportFilters") };

  const context = await requirePermission("candidates:export");
  const { search, ...fields } = parsed.data;
  const maxRows = 10_000;
  const { rows, total } = await listCandidateDirectory({
    ...fields,
    filter: search === undefined ? undefined : parseCandidateFilter(new URLSearchParams(search)),
    exportAll: maxRows,
  });
  if (total > maxRows) {
    return { success: false as const, error: t("exportTooLarge", { total, max: maxRows }) };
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
  /** Hire without an accepted offer: the reason recorded in the history. */
  hire?: { withoutOfferReason: string };
}): Promise<{ success: boolean; error?: string; emailWarning?: string; code?: string }> {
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
    // Reactivation emails the candidate only when asked; Undo passes false.
    ...(parsed.data.status === "active" && parsed.data.reactivation
      ? { reactivation: parsed.data.reactivation }
      : {}),
    ...(parsed.data.status === "hired" && parsed.data.hire
      ? { hire: parsed.data.hire }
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
  /** Set by the MCP server, which answers application by application. */
  surface?: "mcp",
): Promise<Awaited<ReturnType<typeof updateApplicationStatus>>> {
  if (Array.isArray(input?.applicationIds) && input.applicationIds.length > MAX_BULK_APPLICATIONS) {
    const t = await getTranslations("server.pipeline.actions");
    return { success: false, error: t("tooManyApplications", { max: MAX_BULK_APPLICATIONS }) };
  }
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
    ...(surface === "mcp" ? { surface } : {}),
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
    authorImage: string | null;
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

    const events: PersistedDomainEvent[] = [];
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
      events.push(
        await persistNoteAddedEvent(tx, {
          workspaceId: input.workspaceId,
          actorId: user.id,
          candidateId: input.candidateId,
          noteId: note.id,
          mentionedUserIds: mentions.map((m) => m.userId),
        }),
      );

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

      // One "mentioned you" event per teammate , skips self-mentions and
      // anyone whose role cannot open this candidate.
      const visibleToMentioned = await candidateMentionRecipients(tx, {
        workspaceId: input.workspaceId,
        candidateId: input.candidateId,
        userIds: mentions.map((m) => m.userId),
      });
      const notifiable = mentions.filter(
        (m) => m.userId !== user.id && visibleToMentioned.has(m.userId),
      );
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
        await notify(
          {
            workspaceId: input.workspaceId,
            actorUserId: user.id,
            surface: "dashboard",
            event: {
              kind: "team",
              type: "mention",
              candidateId: input.candidateId,
              recipients: notifiable.map((m) => m.userId),
            },
            notificationType: "note.mentioned",
            title: `${user.name} mentioned you on ${candidate.firstName} ${candidate.lastName}`,
            body: parsed.data.body.slice(0, 200),
            href: `/dashboard/candidates/${input.candidateId}`,
            metadata: { noteId: note.id },
            copy: {
              key: "noteMentioned",
              values: {
                actor: user.name,
                candidate: `${candidate.firstName} ${candidate.lastName}`,
              },
            },
            dedupeKey: `mention:${note.id}`,
          },
          tx,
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
          authorImage: user.image ?? null,
          mentions,
        },
      };
    });

    await publishRecordEvents(events);
    if (result.success) {
      revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    }

    return result;
  } catch (error) {
    const message = t("unableToCreateNote");

    log.error({ err: error }, "Failed to create candidate note");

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
        await notify(
          {
            workspaceId: workspace.id,
            actorUserId: user.id,
            surface: "dashboard",
            event: {
              kind: "team",
              type: "mention",
              candidateId: input.candidateId,
              recipients: newlyMentioned.map((mention) => mention.userId),
            },
            notificationType: "note.mentioned",
            title: `${user.name} mentioned you on ${candidateName}`,
            body: parsed.data.body.slice(0, 200),
            href: `/dashboard/candidates/${input.candidateId}`,
            metadata: { noteId: existing.id },
            copy: { key: "noteMentioned", values: { actor: user.name, candidate: candidateName } },
            dedupeKey: `mention:${existing.id}:${row.updatedAt.getTime()}`,
          },
          tx,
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
    log.error({ err: error }, "Failed to update candidate note");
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
    log.error({ err: error }, "Failed to delete candidate note");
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
  /** Add the new candidate to this open job, at its first stage. */
  applyToJobId: z.string().uuid().optional(),
  /** Bring back a trashed candidate with the same email instead of refusing. */
  restoreExisting: z.boolean().optional(),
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
  applyToJobId?: string;
  restoreExisting?: boolean;
}): Promise<{
  success: boolean;
  error?: string;
  /** Stable reason for a refusal the form can act on. */
  code?: "candidateEmailExists" | "candidateInTrash" | "jobNotOpen" | "alreadyApplied";
  /** The trashed candidate that already has this email, so the form can offer to restore it. */
  existingCandidateId?: string;
  candidateId?: string;
  applicationId?: string;
  restored?: boolean;
}> {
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

    await requirePermission(operationPermission("candidate.create"));

    const referral = parsed.data.referral;
    if (referral?.jobId) {
      await requireJobPermission("candidates:edit", referral.jobId);
    }
    const applyToJobId = parsed.data.applyToJobId;
    if (applyToJobId) {
      await requireJobPermission("candidates:edit", applyToJobId);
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
        .select({ id: candidates.id, deletedAt: candidates.deletedAt })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, workspace.id),
            sql`lower(${candidates.email}) = ${email}`,
          ),
        )
        .limit(1);
      // A candidate in the trash is not a duplicate: it can be brought back.
      if (existing && !existing.deletedAt) {
        return { error: t("candidateEmailExists"), code: "candidateEmailExists" } as const;
      }
      if (existing && !parsed.data.restoreExisting) {
        return {
          error: t("candidateInTrash"),
          code: "candidateInTrash",
          existingCandidateId: existing.id,
        } as const;
      }

      const [created] = existing
        ? await tx
            .update(candidates)
            .set({ deletedAt: null, updatedAt: new Date() })
            .where(
              and(
                eq(candidates.id, existing.id),
                eq(candidates.workspaceId, workspace.id),
              ),
            )
            .returning()
        : await tx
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
      // Brought back from the trash, like a restore.
      if (existing) await releaseHoldsOfRestored(workspace.id, existing.id, tx);

      const candidateEvent = await persistDomainEvent(tx, {
        name: existing ? "candidate.updated" : "candidate.created",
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

      // Adding to a job is part of adding the person: both happen or neither,
      // so a closed job never leaves a half-added candidate behind.
      let application: Awaited<ReturnType<typeof createApplicationInTx>> | undefined;
      if (applyToJobId) {
        application = await createApplicationInTx(tx, {
          workspaceId: workspace.id,
          jobId: applyToJobId,
          channel: "manual",
          candidate: { kind: "existing", candidateId: created.id },
          actorUserId: user.id,
        });
        if (!application.ok) throw new ManualApplicationRefused(application.code);
      }

      return {
        candidate: created,
        candidateEvent,
        referralResult,
        application,
        restored: Boolean(existing),
      } as const;
    });

    if ("error" in result) {
      return {
        success: false,
        error: result.error,
        code: result.code,
        ...("existingCandidateId" in result
          ? { existingCandidateId: result.existingCandidateId }
          : {}),
      };
    }

    const { candidate, candidateEvent, referralResult, application, restored } = result;
    if (application?.ok) await application.effects.run();

    await publishPersistedDomainEvents([candidateEvent]);
    await emitWebhookEvent(
      workspace.id,
      restored ? "candidate.updated" : "candidate.created",
      { candidate: serializeCandidate(candidate), eventId: candidateEvent.eventId },
      { skipDomainEvent: true, actorId: user.id, eventId: candidateEvent.eventId },
    );
    await logAuditEvent({
      workspaceId: workspace.id,
      actorId: user.id,
      actorEmail: user.email,
      action: restored ? "candidate.restored" : "candidate.created",
      resourceType: "candidate",
      resourceId: candidate.id,
      severity: "info",
      metadata: { via: "dashboard", applyToJobId: applyToJobId ?? null },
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
    if (applyToJobId) revalidatePath("/dashboard/pipeline");
    return {
      success: true,
      candidateId: candidate.id,
      applicationId: application?.ok ? application.application.id : undefined,
      restored,
    };
  } catch (error) {
    if (error instanceof ManualApplicationRefused) {
      return {
        success: false,
        code: error.code === "alreadyApplied" ? "alreadyApplied" : "jobNotOpen",
        error: error.code === "alreadyApplied" ? t("alreadyApplied") : t("jobNotOpen"),
      };
    }
    if (isCandidateEmailConflict(error)) {
      return {
        success: false,
        error: t("candidateEmailExists"),
        code: "candidateEmailExists",
      };
    }
    log.error({ err: error }, "Failed to create candidate");
    return { success: false, error: t("unableToCreateCandidate") };
  }
}

/** Thrown inside the add-candidate transaction so a refused application rolls it all back. */
class ManualApplicationRefused extends Error {
  constructor(readonly code: string) {
    super(code);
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
      await rewriteSearchText(tx, input.workspaceId, [input.candidateId]);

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
    log.error({ err: error }, "Failed to update candidate avatar");
    return { success: false, error: t("unableToUpdateAvatar") };
  }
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

    const verified = await verifyResumeUpload({
      workspaceId: workspace.id,
      key,
      fileName: parsed.data.fileName,
      fileType: parsed.data.fileType,
      fileSize: parsed.data.fileSize,
    });
    if (!verified) {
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
    const recorded = await recordCandidateFile({
      workspaceId: input.workspaceId,
      candidateId: input.candidateId,
      actorId: user.id,
      file: parsed.data,
      details: parsedDetails,
    });
    const result = recorded
      ? { success: true, file: toAttachedFile(recorded.file, user.name) }
      : { success: false, error: t("candidateNotFound") };

    if (result.success) {
      revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    }

    return result;
  } catch (error) {
    const message = t("unableToUploadFile");

    log.error({ err: error }, "Failed to attach candidate file");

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
  interviewId: z.string().uuid().nullable().optional(),
  rating: z.enum(["strong", "mixed", "weak"]),
  comment: z.string().max(5000).optional(),
  // Wider than the REST body: the form also answers the job's criteria.
  criteria: z
    .array(
      scorecardCreateSchema.shape.criteria.unwrap().element.extend({
        key: z.string().max(120).optional(),
        rating: z.number().int().min(1).max(4).optional(),
        note: z.string().max(MAX_SCORECARD_NOTE_LENGTH).optional(),
      }),
    )
    .max(50)
    .optional(),
  rubricId: z.uuid().nullish(),
});

export async function createScorecard(input: {
  candidateId: string;
  workspaceId: string;
  applicationId: string;
  stageId?: string | null;
  /** The interview the feedback is about. Omit for stage-level feedback. */
  interviewId?: string | null;
  rating: "strong" | "mixed" | "weak";
  comment?: string;
  criteria?: ScorecardEntry[];
  /** The criteria version the entries answer. */
  rubricId?: string | null;
  /** See `createScorecardForApi`. */
  expectedUpdatedAt?: string | null;
}): Promise<{ success: boolean; error?: string; conflict?: boolean }> {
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
    await requireCandidatePermission(operationPermission("scorecard.submit"), input.candidateId);
    await requireApplicationPermission(operationPermission("scorecard.submit"), parsed.data.applicationId);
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
        interviewId: parsed.data.interviewId ?? null,
        rating: parsed.data.rating,
        comment: parsed.data.comment,
        criteria: parsed.data.criteria,
        rubricId: parsed.data.rubricId,
      },
      expectedUpdatedAt: input.expectedUpdatedAt,
    });
    revalidatePath(`/dashboard/candidates/${input.candidateId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) {
      const code = (error.details as { code?: string } | undefined)?.code;
      if (code === "interview_not_ended") {
        return { success: false, error: t("interviewFeedbackNotYet") };
      }
      if (code === "interview_not_held") {
        return { success: false, error: t("interviewFeedbackNotHeld") };
      }
      if (code === "scorecard_changed") {
        return { success: false, conflict: true, error: error.message };
      }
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
    const events = await db.transaction(async (tx) => {
      const [added] = await tx
        .insert(candidateTags)
        .values({
          workspaceId: input.workspaceId,
          candidateId: input.candidateId,
          label: parsed.data.label,
          createdById: user.id,
        })
        .onConflictDoNothing()
        .returning({ id: candidateTags.id });
      if (!added) return [];
      return [
        await persistTagEvent(tx, "candidate.tag_added", {
          workspaceId: input.workspaceId,
          actorId: user.id,
          candidateId: input.candidateId,
          tagId: added.id,
        }),
      ];
    });
    await publishRecordEvents(events);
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
    const { organization: workspace, user } = await getWorkspaceContext();
    if (workspace.id !== input.workspaceId) {
      return { success: false, error: t("workspaceAccessDenied") };
    }
    await requireCandidatePermission("candidates:edit", input.candidateId);
    // Match the tag to the candidate the caller was checked against. Without
    // the candidate predicate, a caller scoped to one candidate could delete a
    // tag on a candidate outside their scope.
    const events = await db.transaction(async (tx) => {
      const removed = await tx
        .delete(candidateTags)
        .where(
          and(
            eq(candidateTags.id, input.tagId),
            eq(candidateTags.workspaceId, input.workspaceId),
            eq(candidateTags.candidateId, input.candidateId),
          ),
        )
        .returning({ id: candidateTags.id });
      return Promise.all(
        removed.map((tag) =>
          persistTagEvent(tx, "candidate.tag_removed", {
            workspaceId: input.workspaceId,
            actorId: user.id,
            candidateId: input.candidateId,
            tagId: tag.id,
          }),
        ),
      );
    });
    await publishRecordEvents(events);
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
  /** One per open composer, so a double click queues the batch once. */
  batchId: z.uuid().optional(),
  previewCandidateId: z.uuid().optional(),
});

export type BulkEmailSkipped = { sample: number; suppressed: number; consentEnded: number; missingValue: number };

type BulkEmailContext = {
  workspace: { id: string; name: string };
  userName: string;
  prepared: Awaited<ReturnType<typeof prepareBulkEmail>>;
};

/** Validate a bulk email request and render it per recipient. Shared by preview and send. */
async function loadBulkEmail(
  input: z.infer<typeof bulkEmailSchema>,
): Promise<{ ok: true; context: BulkEmailContext } | { ok: false; error: string }> {
  const t = await getTranslations("server.candidates.actions");
  await requirePermission("collab:write");
  const unavailable = findUnavailableVariables(`${input.subject}\n${input.body}`, "general");
  if (unavailable.length > 0) {
    return {
      ok: false,
      error: t("bulkEmailVariableUnavailable", {
        variables: unavailable.map((name) => `{{${name}}}`).join(", "),
      }),
    };
  }
  const { organization: workspace, user } = await getWorkspaceContext();
  const prepared = await prepareBulkEmail({
    workspaceId: workspace.id,
    actor: await resolveSearchActor(),
    candidateIds: input.candidateIds,
    subject: input.subject,
    body: input.body,
    companyName: workspace.name,
    senderName: user.name,
  });
  return { ok: true, context: { workspace, userName: user.name, prepared } };
}

export type BulkEmailPreview =
  | {
      ok: true;
      /** Who will receive the email. */
      recipients: Array<{ id: string; name: string; email: string }>;
      /** The email as the chosen recipient will read it. Null when nobody can receive it. */
      sample: { candidateId: string; name: string; email: string; subject: string; body: string } | null;
      skipped: BulkEmailSkipped;
      unavailable: number;
    }
  | { ok: false; error: string };

/**
 * Show a bulk email exactly as it will be sent to one real recipient, and
 * count who will be skipped and why. Nothing is queued.
 */
export async function previewBulkCandidateEmail(input: {
  candidateIds: string[];
  subject: string;
  body: string;
  previewCandidateId?: string;
}): Promise<BulkEmailPreview> {
  const t = await getTranslations("server.candidates.actions");
  const parsed = bulkEmailSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: await issueMessage(parsed.error.issues[0]?.message, "invalidBulkEmail") };
  }
  const loaded = await loadBulkEmail(parsed.data);
  if (!loaded.ok) return loaded;
  const { recipients, skipped, unavailable } = loaded.context.prepared;
  const chosen =
    recipients.find((recipient) => recipient.candidateId === parsed.data.previewCandidateId) ??
    recipients[0] ??
    null;
  if (recipients.length === 0 && unavailable === parsed.data.candidateIds.length) {
    return { ok: false, error: t("noMatchingCandidates") };
  }
  return {
    ok: true,
    recipients: recipients.map((recipient) => ({
      id: recipient.candidateId,
      name: recipient.name,
      email: recipient.email,
    })),
    sample: chosen
      ? {
          candidateId: chosen.candidateId,
          name: chosen.name,
          email: chosen.email,
          subject: chosen.subject,
          body: chosen.bodyText,
        }
      : null,
    skipped,
    unavailable,
  };
}

/**
 * Queue a (template-interpolated) email for up to 50 candidates through the
 * outbox: each row is retried with backoff, honors the suppression list, adds
 * an unsubscribe link and a Reply-To, and is recorded in the candidate's
 * conversation only once the provider accepted it. Subject and body may
 * contain the variables of the "general" template type; they are filled per
 * candidate server-side. The request waits a few seconds for delivery, then
 * returns while the outbox finishes the rest.
 */
export async function sendBulkCandidateEmail(input: {
  candidateIds: string[];
  subject: string;
  body: string;
  batchId?: string;
}): Promise<{
  success: boolean;
  error?: string;
  /** Emails queued. */
  queued: number;
  /** Of those, how many the provider had accepted when the request returned. */
  sent: number;
  /** Rows that ended in a terminal failure, or could not be queued. */
  failed: number;
  skipped: BulkEmailSkipped;
}> {
  const t = await getTranslations("server.candidates.actions");
  const none: BulkEmailSkipped = { sample: 0, suppressed: 0, consentEnded: 0, missingValue: 0 };
  const parsed = bulkEmailSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidBulkEmail"),
      queued: 0,
      sent: 0,
      failed: 0,
      skipped: none,
    };
  }
  const loaded = await loadBulkEmail(parsed.data);
  if (!loaded.ok) {
    return { success: false, error: loaded.error, queued: 0, sent: 0, failed: 0, skipped: none };
  }
  const { workspace, prepared } = loaded.context;
  const { user } = await getWorkspaceContext();
  const batchId = parsed.data.batchId ?? randomUUID();
  await recordSkippedBulkEmail({
    workspaceId: workspace.id,
    actorId: user.id,
    batchId,
    skipped: prepared.skippedIds,
  }).catch((error) => emailLog.error({ err: error, workspaceId: workspace.id }, "skipped bulk email not recorded"));
  if (prepared.recipients.length === 0) {
    return {
      success: false,
      error:
        prepared.unavailable === parsed.data.candidateIds.length
          ? t("noMatchingCandidates")
          : t("bulkEmailNoRecipients"),
      queued: 0,
      sent: 0,
      failed: 0,
      skipped: prepared.skipped,
    };
  }
  if (!(await getWorkspaceEmailSender(workspace.id))) {
    return { success: false, error: t("emailNotConfigured"), queued: 0, sent: 0, failed: 0, skipped: prepared.skipped };
  }

  const ids: string[] = [];
  let unqueued = 0;
  for (const recipient of prepared.recipients) {
    try {
      ids.push(
        await enqueueEmailOutbox(
          workspace.id,
          "candidate.bulk",
          {
            candidateId: recipient.candidateId,
            candidateEmail: recipient.email,
            candidateName: recipient.name,
            applicationId: recipient.applicationId,
            subject: recipient.subject,
            bodyHtml: recipient.bodyHtml,
          },
          `bulk-candidate:${batchId}:${recipient.candidateId}`,
          user.id,
        ),
      );
    } catch (error) {
      emailLog.error(
        { err: error, workspaceId: workspace.id, candidateId: recipient.candidateId },
        "bulk candidate email could not be queued",
      );
      unqueued += 1;
    }
  }

  let sent = 0;
  let failed = unqueued;
  try {
    const outcome = await withDeliveryBudget(processEmailOutbox({ ids, workspaceId: workspace.id }));
    if (!outcome.timedOut) {
      sent = outcome.value.sent;
      failed += outcome.value.failed;
    }
  } catch (error) {
    // The rows exist, so the outbox owns them now and will retry.
    emailLog.error({ err: error, workspaceId: workspace.id }, "bulk candidate email processing failed after queueing");
  }

  revalidatePath("/dashboard/candidates");
  revalidatePath("/dashboard/inbox");
  return { success: true, queued: ids.length, sent, failed, skipped: prepared.skipped };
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

  // Also grab latest AI evaluation for context, unless blind feedback keeps it
  // from this author.
  const { aiEvaluations } = await import("@harly/db");
  const evaluationHidden = row.applicationId
    ? (await hiddenScoreApplicationIds(await resolveSearchActor(), [row.applicationId])).has(row.applicationId)
    : false;
  const evalFacts =
    row.applicationId && !evaluationHidden
      ? (await loadScoreFacts(workspace.id, [row.applicationId])).get(row.applicationId)
      : undefined;
  const [storedEvaluation] = row.applicationId && !evaluationHidden
    ? await db
        .select({
          rubricId: aiEvaluations.rubricId,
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
  // The draft is for the candidate: no text that may repeat a private criterion.
  const [evalRow] = storedEvaluation
    ? await shareableEvaluationText([storedEvaluation], "outside")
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
      aiEvidenceCoverage: evalFacts ? describeCoverage(evalFacts) : null,
      aiRecommendation: evalRow?.recommendation ?? null,
      aiEvaluationSummary: evalRow?.summary || null,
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
    if (isAiLimitError(error)) return { ok: false, error: (await getTranslations("server.aiUsage"))("limitReached") };
    log.error({ err: error }, "Email draft AI failed");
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
  /** One per compose: a retry of the same compose reuses it, a new compose gets a new one. */
  idempotencyKey?: string;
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
    const { organization: workspace, user } = await getWorkspaceContext();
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
    // One sending path: every composer email goes through the canonical sender,
    // which reserves the idempotency key, sends from the real sender identity,
    // adds the Reply-To and records the message only once the provider accepted it.
    // The key is per compose (the composer rotates it after each send); without
    // one, every call is a distinct send, never a replay of an identical earlier one.
    const canonical = await sendCanonicalEmail({
      workspaceId: input.workspaceId,
      idempotencyKey: parsed.data.idempotencyKey ?? randomUUID(),
      candidateId: input.candidateId,
      applicationId:
        explicitThread?.applicationId ?? latestApplication?.id ?? null,
      threadId: explicitThread?.id ?? null,
      toEmail: parsed.data.toEmail,
      subject: parsed.data.subject,
      textBody: parsed.data.body,
      htmlBody: parsed.data.html ?? null,
      authorId: user.id,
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
  } catch (error) {
    const tMailbox = await getTranslations("server.mailbox");
    if (isMailDeliveryConflictError(error)) {
      return { success: false, error: deliveryConflictMessage(error.code, tMailbox) };
    }
    emailLog.error(
      error,
      "candidate email action failed before delivery completed",
    );
    return {
      success: false,
      error:
        error instanceof SampleRecipientError || error instanceof SuppressedRecipientError
          ? canonicalSendFailureMessage(error, tMailbox)
          : t("unableToSendMessage"),
    };
  }
}

// ── Candidate deletion lifecycle ──

const candidateIdsSchema = z.array(z.string().min(1)).min(1).max(200);

/** Move a candidate to trash. Does not enqueue a durable purge job. */
export async function trashCandidateAction(
  candidateId: string,
): Promise<CandidateActionState> {
  await requireCandidatePermission(operationPermission("candidate.delete"), candidateId);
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

  await requirePermission(operationPermission("candidate.delete"));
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
    if ("legalHold" in result && result.legalHold) {
      await markCandidateDeletionBlocked(
        job.id,
        result.error,
        `trash:${user.id}`,
      );
      return { success: false, error: result.error };
    }
    await markCandidateDeletionFailed(
      job.id,
      result.error,
      `trash:${user.id}`,
    );
    revalidatePath("/dashboard/candidates");
    // What the worker will do next, said to whoever asked.
    const next = job.attempts + 1 >= MAX_ATTEMPTS ? t("deletionStopped") : t("deletionKeepsTrying");
    return { success: false, error: `${result.error} ${next}` };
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
    if (isAiLimitError(error)) return { ok: false, error: (await getTranslations("server.aiUsage"))("limitReached") };
    log.error({ err: error }, "Scorecard refine AI failed");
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
    if (isAiLimitError(error)) return { ok: false, error: (await getTranslations("server.aiUsage"))("limitReached") };
    log.error({ err: error }, "Scorecard attribute AI failed");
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

const confirmedItemsSchema = z
  .array(
    z.object({
      interviewId: z.string().uuid(),
      provider: z.enum(["google_calendar", "outlook_calendar", "teams", "zoom", "cal"]),
    }),
  )
  .min(1)
  .max(100);

/**
 * "I removed these by hand": for what a disconnected provider keeps Harly from
 * removing, by someone who may delete this candidate.
 */
export async function confirmRemovedByHandAction(
  candidateId: string,
  items: unknown,
): Promise<CandidateActionState> {
  const t = await getTranslations("server.candidates.actions");
  await requireCandidatePermission("candidates:delete", candidateId);
  const { organization, user } = await getWorkspaceContext();
  const parsed = confirmedItemsSchema.safeParse(items);
  if (!parsed.success) return { success: false, error: t("removalNotFound") };
  const outcome = await confirmRemovedByHand({
    workspaceId: organization.id,
    candidateId,
    actor: { id: user.id, email: user.email },
    items: parsed.data,
  });
  revalidatePath("/dashboard/candidates");
  if (outcome === "confirmed") return { success: true };
  return {
    success: false,
    error: t(
      outcome === "connected" ? "removalConnected" : outcome === "audit_failed" ? "removalNotRecorded" : "removalNotFound",
    ),
  };
}
