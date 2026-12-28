"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import {
  activityEvents,
  applications,
  db,
  documentAssociations,
  jobs,
  offers,
  signatureFields,
  documents,
  workflowDocumentTemplates,
} from "@harly/db";

import { can, requireApplicationPermission, requireOfferPermission } from "@/features/workspaces/permissions-server";
import { resolveDocumentAccessInScope } from "@/features/documents/scope-access";
import { createLogger } from "@/lib/logger";
import { getWorkspaceEsignStatus } from "@/lib/esign/config";
import { getOrCreateNativeOfferDocument } from "@/lib/esign/native/offer-signing";
import { discardOfferLetter } from "@/lib/esign/offer-cycle";
import {
  cancelOfferApproval,
  decideOfferApproval,
  OfferApprovalError,
  requestOfferApproval,
} from "./approval";
import { hasPendingApproval, workspaceRequiresOfferApproval } from "./approval-policy";
import {
  assertOfferTerms,
  getWorkspaceTimeZone,
  hashOfferTerms,
  normalizeCurrencyCode,
} from "./core";
import {
  extendOfferDeadline,
  OfferDeadlineError,
} from "./deadlines";
import {
  decideOfferNow,
  getOfferRecord,
  hasSendInFlight,
  OfferLifecycleError,
  sendOfferNow,
  withdrawOfferNow,
} from "./lifecycle";
import { OfferDecisionError } from "./decision";
import { calendarDayInTimeZone } from "./dates";
import { OFFER_DECLINE_REASON_CODES } from "./shared";
import {
  persistOfferEvent,
  publishOfferEvents,
  type PersistedOfferEvent,
} from "./events";
import { operationPermission } from "@/features/workspaces/operation-permissions";
import { offerCreationBlockInTx } from "./creation-gate";

const log = createLogger("offers");

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/** A business rule that stops an action. `key` is under `server.offers.actions`. */
class OfferRuleError extends Error {
  constructor(readonly key: string) {
    super(key);
  }
}

function offerFieldsSchema(t: Translate) {
  return z.object({
    title: z.string().trim().min(1, t("titleRequired")).max(200),
    salaryAmount: z.number().int().positive().max(100_000_000).nullable(),
    currency: z.string().trim().max(8).nullable(),
    salaryPeriod: z.enum(["annual", "monthly"]).nullable(),
    equity: z.string().trim().max(120).nullable(),
    startDate: z.iso.datetime().nullable(),
    expiresAt: z.iso.datetime().nullable(),
    notes: z.string().trim().max(5000).nullable(),
    letterTemplateId: z.uuid().nullable().optional(),
  });
}

function buildCreateOfferSchema(t: Translate) {
  return offerFieldsSchema(t).extend({
    applicationId: z.uuid(),
    documentIds: z.array(z.uuid()).max(20).optional().default([]),
    /** The closed offer this one replaces when an offer is re-issued. */
    supersedesOfferId: z.uuid().nullable().optional(),
  });
}

function buildUpdateOfferSchema(t: Translate) {
  return offerFieldsSchema(t).extend({
    offerId: z.uuid(),
  });
}

type ActionResult = { success: boolean; error?: string; warning?: string };
type CreateOfferResult = ActionResult & { offerId?: string };

type OfferFieldsInput = {
  title: string;
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  equity: string | null;
  startDate: string | null;
  expiresAt: string | null;
  notes: string | null;
  letterTemplateId?: string | null;
};

/** Validate the terms and return the normalised values, or the error copy. */
async function checkTerms(
  workspaceId: string,
  t: Translate,
  data: OfferFieldsInput,
): Promise<{ ok: true; currency: string | null } | { ok: false; error: string }> {
  const currency = normalizeCurrencyCode(data.currency);
  const terms = assertOfferTerms(
    {
      salaryAmount: data.salaryAmount,
      currency,
      salaryPeriod: data.salaryPeriod,
      startDate: data.startDate ? new Date(data.startDate) : null,
      expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
    },
    { timeZone: await getWorkspaceTimeZone(workspaceId) },
  );
  if (!terms.ok) return { ok: false, error: t(`terms.${terms.code}`) };
  return { ok: true, currency };
}

/** The template must be an active one of this workspace. */
async function templateIsUsable(workspaceId: string, templateId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: workflowDocumentTemplates.id })
    .from(workflowDocumentTemplates)
    .where(
      and(
        eq(workflowDocumentTemplates.workspaceId, workspaceId),
        eq(workflowDocumentTemplates.id, templateId),
        isNull(workflowDocumentTemplates.archivedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

function lifecycleMessage(t: Translate, error: OfferLifecycleError): string {
  if (error.code === "deliveryFailed" && error.detail) return error.detail;
  return t(`lifecycle.${error.code}`);
}

export async function createOffer(input: {
  applicationId: string;
  title: string;
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  equity: string | null;
  startDate: string | null;
  expiresAt: string | null;
  notes: string | null;
  letterTemplateId?: string | null;
  supersedesOfferId?: string | null;
  documentIds?: string[];
}): Promise<CreateOfferResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = buildCreateOfferSchema(t).safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("invalidOffer"),
    };
  }

  let context;
  try {
    context = await requireApplicationPermission(
      operationPermission("offer.create"),
      parsed.data.applicationId,
    );
  } catch (error) {
    log.error(error, "createOffer failed");
    return { success: false, error: t("noPermission") };
  }
  const workspaceId = context.organization.id;

  const checked = await checkTerms(workspaceId, t, parsed.data);
  if (!checked.ok) return { success: false, error: checked.error };

  const [application] = await db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      status: applications.status,
    })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.id, parsed.data.applicationId),
      ),
    )
    .limit(1);

  if (!application) {
    return { success: false, error: t("applicationNotFound") };
  }
  if (application.status !== "active") {
    return { success: false, error: t("applicationNotActive") };
  }

  if (parsed.data.letterTemplateId && !(await templateIsUsable(workspaceId, parsed.data.letterTemplateId))) {
    return { success: false, error: t("templateNotFound") };
  }

  if (parsed.data.supersedesOfferId) {
    const [previous] = await db
      .select({ id: offers.id })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          eq(offers.id, parsed.data.supersedesOfferId),
          eq(offers.applicationId, application.id),
          inArray(offers.status, ["declined", "expired", "withdrawn"]),
        ),
      )
      .limit(1);
    if (!previous) return { success: false, error: t("supersedesInvalid") };
  }

  if (parsed.data.documentIds.length > 0) {
    const accessible = await Promise.all(
      parsed.data.documentIds.map((documentId) =>
        resolveDocumentAccessInScope({
          documentId,
          workspaceId,
          userId: context.user.id,
          roleKey: context.roleKey,
        }),
      ),
    );
    if (accessible.some((document) => !document)) {
      return { success: false, error: t("documentsNotAccessible") };
    }
  }

  let newOfferId: string | undefined;
  let createdEvent: PersistedOfferEvent | undefined;
  const transactionError = await db
    .transaction(async (tx) => {
      const [lockedApplication] = await tx
        .select({
          id: applications.id,
          candidateId: applications.candidateId,
          jobId: applications.jobId,
          currentStageId: applications.currentStageId,
          status: applications.status,
        })
        .from(applications)
        .where(
          and(
            eq(applications.workspaceId, workspaceId),
            eq(applications.id, application.id),
          ),
        )
        .for("update")
        .limit(1);
      if (!lockedApplication) throw new OfferRuleError("applicationNotActive");

      // Active, at the Offer step, and no draft or sent offer yet.
      const { block } = await offerCreationBlockInTx(tx, {
        workspaceId,
        application: lockedApplication,
      });
      if (block === "applicationClosed") throw new OfferRuleError("applicationNotActive");
      if (block === "beforeOfferStage") throw new OfferRuleError("offerStageRequired");
      if (block === "openOfferExists") throw new OfferRuleError("activeOfferExists");

      const [createdOffer] = await tx
        .insert(offers)
        .values({
          workspaceId,
          applicationId: application.id,
          candidateId: lockedApplication.candidateId,
          jobId: lockedApplication.jobId,
          status: "draft",
          title: parsed.data.title,
          salaryAmount: parsed.data.salaryAmount,
          currency: checked.currency,
          salaryPeriod: parsed.data.salaryPeriod,
          equity: parsed.data.equity,
          startDate: parsed.data.startDate ? new Date(parsed.data.startDate) : null,
          expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
          notes: parsed.data.notes,
          letterTemplateId: parsed.data.letterTemplateId ?? null,
          supersedesOfferId: parsed.data.supersedesOfferId ?? null,
          createdById: context.user.id,
        })
        .returning();
      newOfferId = createdOffer?.id;
      if (createdOffer && parsed.data.documentIds.length > 0) {
        await tx.insert(documentAssociations).values(
          parsed.data.documentIds.map((documentId) => ({
            workspaceId,
            documentId,
            targetType: "offer" as const,
            targetId: createdOffer.id,
            createdById: context.user.id,
          })),
        );
      }

      await tx.insert(activityEvents).values({
        workspaceId,
        actorId: context.user.id,
        entityType: "application",
        entityId: lockedApplication.id,
        type: "offer.created",
        metadata: {
          title: parsed.data.title,
          ...(parsed.data.supersedesOfferId
            ? { supersedesOfferId: parsed.data.supersedesOfferId }
            : {}),
        },
      });
      if (createdOffer) {
        createdEvent = await persistOfferEvent(tx, "offer.created", createdOffer, {
          actorUserId: context.user.id,
        });
      }
    })
    .then(() => null)
    .catch((error: unknown) => {
      if (error instanceof OfferRuleError) return t(error.key);
      log.error(error, "createOffer transaction failed");
      return t("unableToCreate");
    });
  if (transactionError) return { success: false, error: transactionError };

  if (createdEvent) {
    await publishOfferEvents([createdEvent]).catch((error) =>
      log.error(error, "offer.created follow-up failed after commit"),
    );
  }
  revalidatePath(`/dashboard/candidates/${application.candidateId}`);
  return { success: true, offerId: newOfferId };
}

/** Edit a draft offer's terms. Sent/decided offers are immutable. */
export async function updateOffer(input: {
  offerId: string;
  title: string;
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  equity: string | null;
  startDate: string | null;
  expiresAt: string | null;
  notes: string | null;
  letterTemplateId?: string | null;
}): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = buildUpdateOfferSchema(t).safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("invalidOffer"),
    };
  }

  let context;
  try {
    context = await requireOfferPermission("offers:manage", parsed.data.offerId);
  } catch (error) {
    log.error(error, "updateOffer failed");
    return { success: false, error: t("noPermission") };
  }
  const workspaceId = context.organization.id;

  const checked = await checkTerms(workspaceId, t, parsed.data);
  if (!checked.ok) return { success: false, error: checked.error };

  const offer = await getOfferRecord(workspaceId, parsed.data.offerId);
  if (!offer) return { success: false, error: t("offerNotFound") };
  if (await hasPendingApproval(workspaceId, offer.id)) {
    return { success: false, error: t("pendingApprovalEdit") };
  }
  if (offer.status !== "draft") {
    return { success: false, error: t("onlyDraftEdit") };
  }
  if (await hasSendInFlight(workspaceId, offer.id)) {
    return { success: false, error: t("beingSent") };
  }
  if (parsed.data.letterTemplateId && !(await templateIsUsable(workspaceId, parsed.data.letterTemplateId))) {
    return { success: false, error: t("templateNotFound") };
  }

  const next = {
    title: parsed.data.title,
    salaryAmount: parsed.data.salaryAmount,
    currency: checked.currency,
    salaryPeriod: parsed.data.salaryPeriod,
    equity: parsed.data.equity,
    startDate: parsed.data.startDate ? new Date(parsed.data.startDate) : null,
    expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
    notes: parsed.data.notes,
    letterTemplateId:
      parsed.data.letterTemplateId === undefined
        ? offer.letterTemplateId
        : parsed.data.letterTemplateId,
  };

  const [updated] = await db
    .update(offers)
    .set({ ...next, updatedAt: new Date() })
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.id, offer.id),
        eq(offers.status, "draft"),
        // Optimistic lock on the version the editor loaded.
        sql`${offers.updatedAt} = ${offer.updatedAtVersion}::timestamptz`,
      ),
    )
    .returning({ id: offers.id });
  if (!updated) {
    return { success: false, error: t("changedWhileEditing") };
  }

  // A letter or signature request built from the old terms must not outlive
  // the edit: the next send regenerates it.
  if (offer.letterTermsHash && offer.letterTermsHash !== hashOfferTerms({ ...offer, ...next })) {
    await discardOfferLetter({
      workspaceId,
      offerId: offer.id,
      reason: "terms_changed",
    }).catch((error: unknown) => log.error({ error, offerId: offer.id }, "updateOffer: letter cleanup failed"));
  }

  revalidatePath(`/dashboard/candidates/${offer.candidateId}`);
  return { success: true };
}

const transitionSchema = z.object({ offerId: z.uuid() });

/** draft -> sent. */
export async function sendOffer(input: {
  offerId: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = transitionSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidOffer") };

  let context;
  try {
    context = await requireOfferPermission(operationPermission("offer.send"), parsed.data.offerId);
  } catch (error) {
    log.error(error, "sendOffer failed");
    return { success: false, error: t("noPermission") };
  }

  let sent;
  try {
    sent = await sendOfferNow({
      workspaceId: context.organization.id,
      actorUserId: context.user.id,
      offerId: parsed.data.offerId,
    });
  } catch (error) {
    if (error instanceof OfferLifecycleError) {
      return { success: false, error: lifecycleMessage(t, error) };
    }
    throw error;
  }

  revalidatePath(`/dashboard/candidates/${sent.offer.candidateId}`);
  return sent.delivery === "manual"
    ? { success: true, warning: t("emailNotConfigured") }
    : { success: true };
}

const draftFieldSchema = z.object({
  type: z.enum(["signature", "text"]),
  page: z.number().int().positive(),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().positive().max(1),
  h: z.number().positive().max(1),
  label: z.string().trim().max(60).nullable().optional(),
  required: z.boolean().default(true),
  order: z.number().int().min(0).default(0),
});

const saveFieldsAndSendSchema = z.object({
  offerId: z.uuid(),
  fields: z.array(draftFieldSchema).min(1).max(40),
});

/**
 * Recruiter-facing "place fields, then send" — the native e-signature
 * counterpart to a plain `sendOffer`. One atomic step: replace the draft
 * `signatureFields` for the offer letter document, freeze them into
 * `documents.fieldsSnapshot`, THEN call `sendOffer` (which does its own
 * outbox-backed, idempotent delivery). Never split "save fields" and "send"
 * into two client-driven calls: that leaves real partial states.
 *
 * The letter is generated from the CURRENT terms (a stale one is replaced), so
 * the fields are always placed on the page the candidate will sign. A
 * `SELECT ... FOR UPDATE` recheck inside the transaction makes a concurrent
 * double-click block and then no-op once the offer left `draft`.
 */
export async function saveOfferSignatureFieldsAndSend(
  input: unknown,
): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = saveFieldsAndSendSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: t("invalidFieldPlacement") };
  }

  let context;
  try {
    context = await requireOfferPermission("offers:manage", parsed.data.offerId);
  } catch (error) {
    log.error(error, "saveOfferSignatureFieldsAndSend failed");
    return { success: false, error: t("noPermission") };
  }
  const workspaceId = context.organization.id;

  const offer = await getOfferRecord(workspaceId, parsed.data.offerId);
  if (!offer) return { success: false, error: t("offerNotFound") };
  if (offer.status !== "draft") {
    return { success: false, error: t("onlyDraftSend") };
  }
  if (offer.expiresAt && offer.expiresAt.getTime() < Date.now()) {
    return { success: false, error: t("lifecycle.expired") };
  }

  const esignStatus = await getWorkspaceEsignStatus(workspaceId);
  if (esignStatus.offerSignatureChannel !== "native") {
    return { success: false, error: t("fieldPlacementNative") };
  }

  let prepared;
  try {
    prepared = await getOrCreateNativeOfferDocument({ workspaceId, offer });
  } catch (error) {
    log.error({ error, offerId: offer.id }, "saveOfferSignatureFieldsAndSend: letter failed");
    return { success: false, error: t("prepareLetterFailed") };
  }
  if (!prepared) {
    return { success: false, error: t("prepareLetterFailed") };
  }

  try {
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ status: offers.status })
        .from(offers)
        .where(and(eq(offers.id, offer.id), eq(offers.workspaceId, workspaceId)))
        .for("update")
        .limit(1);
      if (!locked || locked.status !== "draft") {
        throw new OfferRuleError("offerNotDraft");
      }

      await tx
        .delete(signatureFields)
        .where(eq(signatureFields.documentId, prepared.documentId));

      const inserted = await tx
        .insert(signatureFields)
        .values(
          parsed.data.fields.map((f) => ({
            workspaceId,
            documentId: prepared.documentId,
            type: f.type,
            page: f.page,
            x: f.x,
            y: f.y,
            w: f.w,
            h: f.h,
            label: f.label ?? null,
            required: f.required,
            order: f.order,
            createdById: context.user.id,
          })),
        )
        .returning();

      const snapshot = inserted.map((f) => ({
        id: f.id,
        type: f.type,
        page: f.page,
        x: f.x,
        y: f.y,
        w: f.w,
        h: f.h,
        label: f.label,
        required: f.required,
        order: f.order,
      }));

      await tx
        .update(documents)
        .set({ fieldsSnapshot: snapshot })
        .where(
          and(
            eq(documents.id, prepared.documentId),
            eq(documents.workspaceId, workspaceId),
          ),
        );
    });
  } catch (error) {
    log.error({ error, offerId: offer.id }, "saveOfferSignatureFieldsAndSend: failed to save fields");
    return {
      success: false,
      error: error instanceof OfferRuleError ? t(error.key) : t("fieldsSaveFailed"),
    };
  }

  return sendOffer({ offerId: offer.id });
}

const decisionSchema = transitionSchema.extend({
  decision: z.enum(["accepted", "declined"]),
  declineReasonCode: z.enum(OFFER_DECLINE_REASON_CODES).nullable().optional(),
  declineReason: z.string().trim().max(2000).nullable().optional(),
});

/**
 * sent -> accepted | declined, recorded by a recruiter. Accepting also moves the
 * application to the job's Hired stage and hires it, in one transaction. A
 * decline can carry the reason the candidate gave.
 */
export async function decideOffer(input: {
  offerId: string;
  decision: "accepted" | "declined";
  declineReasonCode?: string | null;
  declineReason?: string | null;
}): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidOffer") };

  let context;
  try {
    context = await requireOfferPermission(operationPermission("offer.decide"), parsed.data.offerId);
  } catch (error) {
    log.error(error, "decideOffer failed");
    return { success: false, error: t("noPermission") };
  }

  let decided;
  try {
    decided = await decideOfferNow({
      workspaceId: context.organization.id,
      actorUserId: context.user.id,
      offerId: parsed.data.offerId,
      decision: parsed.data.decision,
      source: "dashboard",
      declineReasonCode: parsed.data.declineReasonCode ?? null,
      declineReason: parsed.data.declineReason ?? null,
    });
  } catch (error) {
    if (error instanceof OfferLifecycleError) {
      return { success: false, error: lifecycleMessage(t, error) };
    }
    if (error instanceof OfferDecisionError) {
      const key = {
        offerChanged: "offerChanged",
        offerExpired: "expiredDecide",
        // Only a decline from the portal is refused for this.
        offerSigned: "offerChanged",
        applicationNotFound: "applicationNotFound",
        applicationNotActive: "applicationNoLongerActive",
        applicationChanged: "applicationNoLongerActive",
      }[error.code];
      return { success: false, error: t(key) };
    }
    throw error;
  }

  revalidatePath(`/dashboard/candidates/${decided.offer.candidateId}`);
  revalidatePath("/dashboard/pipeline");
  return { success: true };
}

/** draft | sent -> withdrawn (a pending approval request is cancelled with it). */
export async function withdrawOffer(input: {
  offerId: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = transitionSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidOffer") };

  let context;
  try {
    context = await requireOfferPermission(operationPermission("offer.withdraw"), parsed.data.offerId);
  } catch (error) {
    log.error(error, "withdrawOffer failed");
    return { success: false, error: t("noPermission") };
  }

  let withdrawn;
  try {
    withdrawn = await withdrawOfferNow({
      workspaceId: context.organization.id,
      actorUserId: context.user.id,
      offerId: parsed.data.offerId,
    });
  } catch (error) {
    if (error instanceof OfferLifecycleError) {
      return { success: false, error: lifecycleMessage(t, error) };
    }
    throw error;
  }

  revalidatePath(`/dashboard/candidates/${withdrawn.offer.candidateId}`);
  return withdrawn.providerRevoked
    ? { success: true }
    : { success: true, warning: t("providerNotRevoked") };
}

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

function approvalMessage(t: Translate, error: OfferApprovalError): string {
  return t(`approval.${error.code}`);
}

const approvalNoteSchema = z.object({
  offerId: z.uuid(),
  note: z.string().trim().max(2000).nullable().optional(),
});

/** Ask for approval of a draft. Needs `offers:manage`. */
export async function requestApproval(input: {
  offerId: string;
  note?: string | null;
}): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = approvalNoteSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidOffer") };
  let context;
  try {
    context = await requireOfferPermission("offers:manage", parsed.data.offerId);
  } catch {
    return { success: false, error: t("noPermission") };
  }
  try {
    await requestOfferApproval({
      workspaceId: context.organization.id,
      actorUserId: context.user.id,
      offerId: parsed.data.offerId,
      note: parsed.data.note,
    });
  } catch (error) {
    if (error instanceof OfferApprovalError) {
      return { success: false, error: approvalMessage(t, error) };
    }
    throw error;
  }
  revalidatePath("/dashboard/candidates", "layout");
  return { success: true };
}

/** Approve or reject a pending offer. Needs `offers:approve`. */
export async function decideApproval(input: {
  offerId: string;
  decision: "approve" | "reject";
  comment?: string | null;
}): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = z
    .object({
      offerId: z.uuid(),
      decision: z.enum(["approve", "reject"]),
      comment: z.string().trim().max(2000).nullable().optional(),
    })
    .safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidOffer") };
  let context;
  try {
    context = await requireOfferPermission(operationPermission("offer.approve"), parsed.data.offerId);
  } catch {
    return { success: false, error: t("noPermission") };
  }
  try {
    await decideOfferApproval({
      workspaceId: context.organization.id,
      actorUserId: context.user.id,
      offerId: parsed.data.offerId,
      decision: parsed.data.decision,
      comment: parsed.data.comment,
    });
  } catch (error) {
    if (error instanceof OfferApprovalError) {
      return { success: false, error: approvalMessage(t, error) };
    }
    throw error;
  }
  revalidatePath("/dashboard/candidates", "layout");
  return { success: true };
}

/** Take a pending approval request back. Needs `offers:manage`. */
export async function cancelApprovalRequest(input: {
  offerId: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = transitionSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidOffer") };
  let context;
  try {
    context = await requireOfferPermission("offers:manage", parsed.data.offerId);
  } catch {
    return { success: false, error: t("noPermission") };
  }
  try {
    await cancelOfferApproval({
      workspaceId: context.organization.id,
      actorUserId: context.user.id,
      offerId: parsed.data.offerId,
    });
  } catch (error) {
    if (error instanceof OfferApprovalError) {
      return { success: false, error: approvalMessage(t, error) };
    }
    throw error;
  }
  revalidatePath("/dashboard/candidates", "layout");
  return { success: true };
}

// ---------------------------------------------------------------------------
// Deadline
// ---------------------------------------------------------------------------

/** Give the candidate more time to answer a sent (or just expired) offer. */
export async function extendDeadline(input: {
  offerId: string;
  expiresAt: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.offers.actions");
  const parsed = z
    .object({ offerId: z.uuid(), expiresAt: z.iso.datetime() })
    .safeParse(input);
  if (!parsed.success) return { success: false, error: t("invalidOffer") };
  let context;
  try {
    context = await requireOfferPermission("offers:manage", parsed.data.offerId);
  } catch {
    return { success: false, error: t("noPermission") };
  }
  try {
    const extended = await extendOfferDeadline({
      workspaceId: context.organization.id,
      actorUserId: context.user.id,
      offerId: parsed.data.offerId,
      expiresAt: new Date(parsed.data.expiresAt),
    });
    revalidatePath(`/dashboard/candidates/${extended.candidateId}`);
  } catch (error) {
    if (error instanceof OfferDeadlineError) {
      return { success: false, error: t(`terms.${error.code}`) };
    }
    if (error instanceof OfferLifecycleError) {
      return { success: false, error: lifecycleMessage(t, error) };
    }
    throw error;
  }
  return { success: true };
}

// ---------------------------------------------------------------------------
// Form defaults
// ---------------------------------------------------------------------------

export type OfferFormDefaults = {
  title: string;
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  /** The job's compensation range, shown next to the salary field. */
  salaryRange: { min: number | null; max: number | null } | null;
  /** IANA timezone the respond-by date is read in. */
  timeZone: string;
  /** Today (`yyyy-mm-dd`) in that timezone, the earliest respond-by day. */
  today: string;
  requiresApproval: boolean;
  /** Whether the person offering may also write the decision down. */
  canRecordDecision: boolean;
  templates: Array<{ id: string; name: string }>;
  /** Closed offers of this application a new offer can replace. */
  supersedable: Array<{ id: string; title: string; status: string }>;
};

/** Everything the offer form needs for one application, in one round trip. */
export async function getOfferFormDefaults(
  applicationId: string,
): Promise<OfferFormDefaults | null> {
  const parsed = z.uuid().safeParse(applicationId);
  if (!parsed.success) return null;
  let context;
  try {
    context = await requireApplicationPermission("offers:manage", parsed.data);
  } catch {
    return null;
  }
  const workspaceId = context.organization.id;

  const [job] = await db
    .select({
      title: jobs.title,
      salaryMin: jobs.salaryMin,
      salaryMax: jobs.salaryMax,
      currency: jobs.currency,
      salaryPeriod: jobs.salaryPeriod,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(eq(applications.workspaceId, workspaceId), eq(applications.id, parsed.data)),
    )
    .limit(1);
  if (!job) return null;

  const [templates, closed, timeZone, requiresApproval] = await Promise.all([
    db
      .select({ id: workflowDocumentTemplates.id, name: workflowDocumentTemplates.name })
      .from(workflowDocumentTemplates)
      .where(
        and(
          eq(workflowDocumentTemplates.workspaceId, workspaceId),
          isNull(workflowDocumentTemplates.archivedAt),
        ),
      )
      .orderBy(workflowDocumentTemplates.name),
    db
      .select({ id: offers.id, title: offers.title, status: offers.status })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          eq(offers.applicationId, parsed.data),
          or(
            eq(offers.status, "declined"),
            eq(offers.status, "expired"),
            eq(offers.status, "withdrawn"),
          ),
        ),
      )
      .orderBy(desc(offers.createdAt)),
    getWorkspaceTimeZone(workspaceId),
    workspaceRequiresOfferApproval(workspaceId),
  ]);

  const hasRange = job.salaryMin !== null || job.salaryMax !== null;
  const midpoint =
    job.salaryMin !== null && job.salaryMax !== null
      ? Math.round((job.salaryMin + job.salaryMax) / 2)
      : (job.salaryMax ?? job.salaryMin);
  return {
    title: job.title,
    salaryAmount: midpoint,
    currency: midpoint !== null ? job.currency : null,
    salaryPeriod:
      midpoint !== null && (job.salaryPeriod === "annual" || job.salaryPeriod === "monthly")
        ? job.salaryPeriod
        : midpoint !== null
          ? "annual"
          : null,
    salaryRange: hasRange ? { min: job.salaryMin, max: job.salaryMax } : null,
    timeZone,
    today: calendarDayInTimeZone(new Date(), timeZone),
    requiresApproval,
    canRecordDecision: await can("candidates:move"),
    templates,
    supersedable: closed,
  };
}
