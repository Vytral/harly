import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  interviews,
  jobs,
  offers,
  signatureRecipients,
  workspaceSettings,
} from "@harly/db";

import {
  applyTransitionInTx,
  finishTransitionEffects,
  type AppliedTransition,
} from "@/features/applications/transitions";
import { OfferSigningRevocationError } from "@/features/offers/close-for-application";
import { withConcurrencyRetry } from "@/lib/concurrent";
import { APPLICATION_STATE_EMAIL_KINDS, cancelPendingApplicationEmails } from "@/lib/email/deferred";
import { readOfferSignatureState } from "@/lib/esign/offer-signature-state";
import { createLogger } from "@/lib/logger";
import { enforcePersistentRateLimit } from "@/server/api/ratelimit";

import type { PortalPrincipal } from "./messages";
import { asCandidateSees, rejectionNotices } from "./rejection-visibility";
import { WITHDRAW_NOTE_MAX_LENGTH, type WithdrawReason } from "./withdraw-reasons";

const log = createLogger("portal-withdraw");

export type WithdrawResult =
  | { ok: true }
  | {
      ok: false;
      reason: "unavailable" | "changed" | "accepted_offer" | "signing" | "try_again" | "rate_limited";
    };

type Reader = Pick<typeof db, "select">;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Off unless the workspace chose it (unset reads as before 0.7: off). */
export async function candidateWithdrawalEnabled(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ enabled: workspaceSettings.candidateWithdrawEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.enabled === true;
}

/** An accepted offer is an agreement: ending it is a conversation, not a button. */
export async function hasAcceptedOffer(
  workspaceId: string,
  applicationId: string,
  database: Reader = db,
): Promise<boolean> {
  const [row] = await database
    .select({ id: offers.id })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.applicationId, applicationId),
        eq(offers.status, "accepted"),
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function sentOffers(workspaceId: string, applicationId: string, database: Reader = db) {
  return database
    .select({
      id: offers.id,
      esignSubmissionId: offers.esignSubmissionId,
      signatureEnvelopeRefId: offers.signatureEnvelopeRefId,
    })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, workspaceId),
        eq(offers.applicationId, applicationId),
        eq(offers.status, "sent"),
      ),
    );
}

/** Whether the candidate already put their signature on an offer that is still open. */
async function candidateSigned(
  workspaceId: string,
  envelopeIds: string[],
  email: string,
  database: Reader,
) {
  if (envelopeIds.length === 0) return false;
  const [row] = await database
    .select({ id: signatureRecipients.id })
    .from(signatureRecipients)
    .where(
      and(
        eq(signatureRecipients.workspaceId, workspaceId),
        inArray(signatureRecipients.envelopeId, envelopeIds),
        inArray(signatureRecipients.status, ["signed", "completed"]),
        sql`lower(${signatureRecipients.email}) = lower(${email})`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function ownApplication(principal: PortalPrincipal, applicationId: string) {
  const [row] = await db
    .select({
      id: applications.id,
      status: applications.status,
      currentStageId: applications.currentStageId,
      updatedAt: applications.updatedAt,
      ownerId: applications.ownerId,
      jobId: applications.jobId,
      jobTitle: jobs.title,
      email: candidates.email,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
    })
    .from(applications)
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, applications.workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.candidateId, principal.candidateId),
        eq(applications.workspaceId, principal.workspaceId),
      ),
    )
    .limit(1);
  return row ?? null;
}

type Application = NonNullable<Awaited<ReturnType<typeof ownApplication>>>;
type Refusal = Extract<WithdrawResult, { ok: false }>;

export type PreparedWithdrawal = {
  principal: PortalPrincipal;
  application: Application;
  reasonCode: WithdrawReason | null;
  note: string;
};

type Applied =
  | { result: WithdrawResult; followUp?: undefined }
  | { result: WithdrawResult; followUp: () => Promise<void> };

/**
 * What a withdrawal asks before its transaction: the workspace's choice, whose
 * application it is, what they see of it, their daily limit and what the
 * signature provider says. A result means there is nothing to apply.
 */
export async function prepareWithdrawal(
  principal: PortalPrincipal,
  input: { applicationId: string; reasonCode: WithdrawReason | null; note: string },
): Promise<PreparedWithdrawal | WithdrawResult> {
  const { workspaceId, candidateId } = principal;
  const { applicationId, reasonCode } = input;
  const note = input.note.replaceAll("\u0000", "").trim().slice(0, WITHDRAW_NOTE_MAX_LENGTH);
  if (!(await candidateWithdrawalEnabled(workspaceId))) return { ok: false, reason: "unavailable" };
  const application = await ownApplication(principal, applicationId);
  if (!application) return { ok: false, reason: "unavailable" };
  // A double click or a retry: already done.
  if (application.status === "withdrawn") return { ok: true };
  const [seen] = await asCandidateSees(workspaceId, [application]);
  if (seen?.status !== "active") return { ok: false, reason: "changed" };

  try {
    await enforcePersistentRateLimit(`portal-withdraw:${candidateId}`, {
      limit: 10,
      windowMs: 24 * 60 * 60_000,
    });
  } catch {
    return { ok: false, reason: "rate_limited" };
  }

  // DocuSeal can hold a signature that has not reached us yet. Asked before the
  // transaction: no row lock waits for a provider.
  for (const offer of await sentOffers(workspaceId, applicationId)) {
    const signature = await readOfferSignatureState(workspaceId, offer);
    if (signature === "signed") return { ok: false, reason: "signing" };
    if (signature === "unknown") return { ok: false, reason: "try_again" };
  }
  return { principal, application, reasonCode, note };
}

/**
 * The withdrawal itself, in the caller's transaction. `followUp` tells the team
 * and runs the transition's effects: call it once that transaction committed.
 */
export async function applyWithdrawal(
  tx: Tx,
  { principal, application, reasonCode, note }: PreparedWithdrawal,
): Promise<Applied> {
  const { workspaceId } = principal;
  const applicationId = application.id;
  const refuse = (reason: Refusal["reason"]): Applied => ({ result: { ok: false, reason } });
  const [locked] = await tx
    .select({ status: applications.status })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.workspaceId, workspaceId)))
    .for("update");
  if (!locked) return refuse("unavailable");
  if (locked.status === "withdrawn") return { result: { ok: true } };
  const rejectionPending =
    locked.status === "rejected" &&
    (await rejectionNotices(workspaceId, [applicationId], tx)).get(applicationId)?.held === true;
  if (locked.status !== "active" && !rejectionPending) return refuse("changed");
  if (await hasAcceptedOffer(workspaceId, applicationId, tx)) return refuse("accepted_offer");
  const envelopes = (await sentOffers(workspaceId, applicationId, tx)).flatMap((offer) =>
    offer.signatureEnvelopeRefId ? [offer.signatureEnvelopeRefId] : [],
  );
  if (await candidateSigned(workspaceId, envelopes, application.email, tx)) return refuse("signing");

  const applied = await applyTransitionInTx(tx, {
    workspaceId,
    applicationId,
    actorUserId: null,
    transition: { kind: "withdraw" },
    source: { surface: "portal" },
    extras: {
      activity: {
        via: "candidate",
        ...(reasonCode ? { reasonCode } : {}),
        ...(note ? { note } : {}),
        ...(rejectionPending ? { rejectionPending: true } : {}),
      },
      withdrawnPayload: { via: "candidate", reasonCode },
    },
  });
  await cancelPendingApplicationEmails(
    {
      workspaceId,
      applicationId,
      kinds: [...APPLICATION_STATE_EMAIL_KINDS, "automation.email"],
      note: "Cancelled: the candidate withdrew the application.",
    },
    tx,
  );
  return {
    result: { ok: true },
    followUp: async () => {
      await tellTheTeam(principal, application, applied, rejectionPending).catch((error) =>
        log.error({ error, applicationId }, "the team could not be told about a withdrawal"),
      );
      await finishTransitionEffects({ workspaceId, actorUserId: null, effects: [applied.effects] });
    },
  };
}

/**
 * The candidate takes their application back. Upcoming interviews are cancelled,
 * an open offer is closed, queued email and waiting automation steps stop. Only
 * the company can reopen it. A rejection they have not been told about is
 * treated like any application in progress: same checks, same answer.
 */
export async function withdrawOwnApplication(
  principal: PortalPrincipal,
  input: { applicationId: string; reasonCode: WithdrawReason | null; note: string },
): Promise<WithdrawResult> {
  const prepared = await prepareWithdrawal(principal, input);
  if ("ok" in prepared) return prepared;
  let applied: Applied;
  try {
    applied = await withConcurrencyRetry(() => db.transaction((tx) => applyWithdrawal(tx, prepared)));
  } catch (error) {
    if (error instanceof OfferSigningRevocationError) return { ok: false, reason: "try_again" };
    throw error;
  }
  await applied.followUp?.();
  return applied.result;
}

/** The owner and the interviewers, else the job's hiring team. */
async function tellTheTeam(
  { workspaceId, candidateId }: PortalPrincipal,
  application: NonNullable<Awaited<ReturnType<typeof ownApplication>>>,
  applied: AppliedTransition,
  rejectionPending: boolean,
) {
  const panel = await db
    .select({ userId: interviews.interviewerId })
    .from(interviews)
    .where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.applicationId, application.id)));
  const interviewers = panel.flatMap((row) => (row.userId ? [row.userId] : []));
  const named = [...new Set([...(application.ownerId ? [application.ownerId] : []), ...interviewers])];
  const name = `${application.firstName} ${application.lastName}`.trim();
  const withdrawn = applied.effects.events.find((pending) => pending.name === "application.withdrawn");
  const { notify } = await import("@/features/comms/notify");
  await notify({
    workspaceId,
    actorUserId: null,
    surface: "system",
    event: {
      kind: "team",
      type: "candidate.reply",
      applicationId: application.id,
      candidateId,
      jobId: application.jobId,
      ...(named.length > 0 ? { recipients: named, panel: interviewers } : {}),
    },
    notificationType: "candidate.withdrew",
    // The key of the standard "application withdrawn" notice, written after
    // this one: these members read one notice, the one that says who did it.
    dedupeKey: `event:${withdrawn?.event.eventId ?? application.id}`,
    href: `/dashboard/candidates/${candidateId}`,
    copy: {
      key: rejectionPending ? "candidateWithdrewPendingRejection" : "candidateWithdrew",
      values: { name, job: application.jobTitle },
    },
    metadata: { candidateId, jobId: application.jobId },
  });
}
