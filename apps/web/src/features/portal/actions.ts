"use server";

import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { createElement } from "react";
import { and, eq, asc, desc } from "drizzle-orm";
import { z } from "zod";
import { getLocale, getTranslations } from "@/i18n/server";

import {
  applications,
  db,
  jobs,
  offers,
  signatureRecipients,
} from "@harly/db";
import {
  PortalMagicLinkEmail,
  portalMagicLinkSubject,
} from "@harly/emails";
import {
  PORTAL_SESSION_COOKIE,
  createMagicLinkToken,
  deletePortalSession,
  getSinglePortalWorkspace,
  resolvePortalSession,
} from "@/lib/portal-auth";
import { getWorkspaceEmailSender } from "@/lib/email";
import { passesPortalRateLimit, pseudonymize } from "@/lib/portal-rate-limit";
import { getPortalAuthMethods } from "@/lib/portal-auth-methods";
import { findActiveCandidateByEmail } from "@/lib/portal-credentials";
import { portalDestination, withPortalDestination } from "@/lib/portal-destination";
import { createLogger } from "@/lib/logger";
import { isHoneypotTripped } from "@/lib/honeypot";
import { normalizeJobApplicationConfig } from "@/features/jobs/config";
import {
  validatePortalApplication,
  type PortalApplicationValidationError,
} from "@/features/portal/application-validation";
import { magicLinkDelivery } from "@/features/portal/magic-link-delivery";
import {
  createApplication,
  type CreateApplicationFailureCode,
} from "@/features/applications/create-application";
import { getApplicationConflictMessage } from "@/features/applications/data";
import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { clientIp, enforceRateLimit } from "@/server/api/ratelimit";
import { offerHasExpired } from "@/features/offers/core";
import { resolveMergedCandidateId } from "@/features/candidates/merged-pointer";
import { freshEsignContext, getSubmission } from "@/lib/esign/client";
import { signerSigningUrl } from "@/lib/esign/offer-signing";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import {
  readOfferSignatureState,
  recordSignature,
  submissionIsSigned,
  type OfferSignatureState,
} from "@/lib/esign/offer-signature-state";

const log = createLogger("portal-actions");

const emailSchema = z.string().email().max(254).toLowerCase().trim();

export type SendMagicLinkResult = { ok: true } | { ok: false; error: string };

type Translate = (key: string, values?: Record<string, string | number>) => string;

function applicationValidationMessage(
  t: Translate,
  error: PortalApplicationValidationError,
): string {
  if (error.code === "minLength") return t("minLength", { min: error.min });
  return t(error.code);
}

// Used as the form's progressive-enhancement action. This ensures a submit
// that happens before the client component hydrates is still handled by the
// server action instead of falling back to GET /portal/login?email=....
export async function sendPortalMagicLinkFormAction(
  formData: FormData,
): Promise<void> {
  const email = formData.get("email");
  await sendPortalMagicLinkAction(
    typeof email === "string" ? email : "",
    portalDestination(formData.get("next")) ?? undefined,
  );
}

export async function sendPortalMagicLinkAction(
  email: string,
  next?: string,
): Promise<SendMagicLinkResult> {
  const t = await getTranslations("server.portal.actions");
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) {
    return { ok: false, error: t("invalidEmail") };
  }

  const workspace = await getSinglePortalWorkspace();
  if (!workspace) {
    return { ok: false, error: t("portalUnavailable") };
  }
  const workspaceId = workspace.id;
  // The server decides: a magic link is only sent when the recruiter enabled it
  // and outgoing email actually exists.
  const methods = await getPortalAuthMethods(workspaceId);
  if (!methods.magicLink) {
    return { ok: false, error: t("magicLinkUnavailable") };
  }

  const requestHeaders = await headers();
  const ip = clientIp(
    new Request("http://harly.local", {
      headers: {
        "x-forwarded-for": requestHeaders.get("x-forwarded-for") ?? "",
        "x-real-ip": requestHeaders.get("x-real-ip") ?? "",
      },
    }),
  );
  try {
    await enforceRateLimit(`public:portal-magic:${ip}`, {
      limit: 10,
      windowMs: 15 * 60_000,
    });
  } catch {
    return { ok: true };
  }

  // Limit delivery per recipient as well as token creation. createMagicLinkToken
  // deletes the recipient's earlier rows, so counting table rows can never
  // reach the limit; use a persistent rate-limit bucket keyed by the
  // pseudonymized address instead.
  try {
    const withinLimit = await passesPortalRateLimit(
      `magicmail:${workspaceId}:${pseudonymize(`email:${parsed.data.toLowerCase()}`)}`,
      [{ limit: 3, windowMs: 15 * 60_000 }],
    );
    if (!withinLimit) return { ok: true };
  } catch {
    return { ok: false, error: t("sendLinkFailed") };
  }

  try {
    // Whether a link can be delivered at all depends on the installation, not on
    // the address, so it can be reported before looking anyone up.
    const sender = await getWorkspaceEmailSender(workspaceId);
    const delivery = magicLinkDelivery({
      nodeEnv: process.env.NODE_ENV,
      hasSender: Boolean(sender),
      email: parsed.data,
    });
    if (delivery === "drop") {
      // Production without a working sender: nothing would be delivered, so do
      // not claim it was.
      log.error(
        { workspaceId },
        "Portal magic link not delivered: no email sender is configured",
      );
      return { ok: false, error: t("sendLinkFailed") };
    }

    // The lookup, the token and the email all happen after the response, so the
    // time this action takes is the same whether or not the address applied.
    const email = parsed.data;
    after(async () => {
      try {
        // Only an existing candidate gets a link. An address nobody applied with
        // answers exactly like one that did, so the form cannot be used to find
        // out who has applied; a candidate record is created when someone applies.
        const candidate = await findActiveCandidateByEmail(workspaceId, email);
        if (!candidate) return;
        const token = await createMagicLinkToken(workspaceId, email);
        const url = withPortalDestination(
          `${getHarlyPublicOrigin()}/portal/magic?token=${token}`,
          next,
        );

        // Development only: print the link instead of mailing it when no sender
        // is configured or the address is on a reserved test domain (RFC 2606),
        // so demo candidates can sign in locally without real mail going out.
        // magicLinkDelivery() never returns "log" in production.
        if (delivery === "send" && sender) {
          await sender.send({
            to: email,
            subject: portalMagicLinkSubject(candidate.preferredEmailLocale),
            react: createElement(PortalMagicLinkEmail, {
              candidateName: candidate.firstName,
              loginUrl: url,
              locale: candidate.preferredEmailLocale,
            }),
          });
        } else {
          console.info(`[portal] Magic link for ${email}: ${url}`);
        }
      } catch (err) {
        log.error(err, "sendPortalMagicLinkAction failed");
      }
    });
    return { ok: true };
  } catch (err) {
    log.error(err, "sendPortalMagicLinkAction failed");
    return { ok: false, error: t("sendLinkFailed") };
  }
}

export async function signOutPortalAction(): Promise<void> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  if (raw) {
    await deletePortalSession(raw);
    cookieStore.delete(PORTAL_SESSION_COOKIE);
  }
}

type ApplyInput = {
  jobId: string;
  answers: Record<string, string>;
  resumeKey?: string;
  resumeFileName?: string;
  resumeFileType?: string;
  resumeFileSize?: number;
  consentGiven?: boolean;
  /** Hidden bot-trap field; real people never fill it. */
  honeypot?: string;
};

export async function applyToJobAction(
  input: ApplyInput,
): Promise<{ ok: boolean; applicationId?: string; error?: string }> {
  const t = await getTranslations("server.portal.actions");
  if (isHoneypotTripped(input.honeypot)) {
    return { ok: false, error: t("unauthorized") };
  }
  const tValidation = await getTranslations("server.portal.applicationValidation");
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
    if (!token) return { ok: false, error: t("unauthorized") };

    const session = await resolvePortalSession(token);
    if (!session) return { ok: false, error: t("unauthorized") };

    // Same visibility rule as the career page: open, published, not expired.
    const [job] = await db
      .select({ id: jobs.id, applicationConfig: jobs.applicationConfig })
      .from(jobs)
      .where(
        and(
          eq(jobs.id, input.jobId),
          eq(jobs.workspaceId, session.workspaceId),
          publicJobVisibilityConditions(),
        ),
      )
      .limit(1);
    if (!job) return { ok: false, error: t("jobNotOpen") };

    // The job's current form decides what is asked; a question removed from the
    // form is never required again.
    const applicationConfig = normalizeJobApplicationConfig(job.applicationConfig);
    const resumeKey = applicationConfig.sections.profile.resume.visibility === "disabled"
      ? undefined
      : input.resumeKey;
    const validation = validatePortalApplication({
      workspaceId: session.workspaceId,
      resumeRequired:
        applicationConfig.sections.profile.resume.visibility === "required",
      resumeKey,
      answers: input.answers,
      questions: applicationConfig.questions.map((question) => ({
        id: question.id,
        key: question.id,
        type: question.type,
        required: question.required,
        minLength: question.minLength ?? null,
        options: question.options ?? [],
      })),
    });
    if (!validation.ok) {
      return { ok: false, error: applicationValidationMessage(tValidation, validation) };
    }

    const requestHeaders = await headers();
    const ipAddress = clientIp(
      new Request("http://harly.local", {
        headers: {
          "x-forwarded-for": requestHeaders.get("x-forwarded-for") ?? "",
          "x-real-ip": requestHeaders.get("x-real-ip") ?? "",
        },
      }),
    );

    const outcome = await createApplication({
      workspaceId: session.workspaceId,
      jobId: job.id,
      channel: "portal",
      candidate: { kind: "existing", candidateId: session.candidateId },
      submission: {
        questionAnswers: validation.answers,
        resume: resumeKey
          ? {
              key: resumeKey,
              fileName: input.resumeFileName,
              fileType: input.resumeFileType,
              fileSize: input.resumeFileSize,
            }
          : null,
        consent: {
          given: input.consentGiven === true,
          ipAddress,
          userAgent: requestHeaders.get("user-agent") ?? null,
        },
      },
      locale: await getLocale(),
    });
    if (!outcome.ok) {
      return { ok: false, error: portalFailureMessage(t, outcome.code) };
    }
    return { ok: true, applicationId: outcome.application.id };
  } catch (error) {
    const conflict = getApplicationConflictMessage(error);
    if (conflict) return { ok: false, error: conflict };
    log.error(error, "applyToJobAction failed");
    return { ok: false, error: t("submitFailed") };
  }
}

function portalFailureMessage(
  t: Translate,
  code: CreateApplicationFailureCode,
): string {
  switch (code) {
    case "jobNotFound":
    case "jobNotOpen":
      return t("jobNotOpen");
    case "alreadyApplied":
      return t("alreadyApplied");
    case "notAccepting":
      return t("pipelineNotConfigured");
    case "resumeInvalid":
    case "resumeRequired":
      return t("resumeInvalid");
    case "consentRequired":
      return t("consentRequired");
    case "candidateNotFound":
    case "candidateBeingCreated":
      return t("unauthorized");
  }
}

/**
 * Return the DocuSeal hosted signing URL for an offer the candidate was sent via
 * e-signature. Auth is the candidate portal session (JWT), not a dashboard
 * session. Signing URLs are bearer credentials: they are generated from a
 * fresh, provider-verified response and never persisted or reused from the
 * recipient row. `completed_redirect_url` was baked into the submission and
 * returns the candidate to the portal after signing.
 */
export async function createOfferSigningViewAction(input: {
  applicationId: string;
}): Promise<{ ok: true; signingUrl: string } | { ok: false; error: string; signed?: true }> {
  const t = await getTranslations("server.portal.actions");
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return { ok: false, error: t("sessionExpired") };
  const session = await resolvePortalSession(token);
  if (!session) return { ok: false, error: t("sessionExpired") };

  // The offer must belong to this candidate's application in this workspace and
  // be an e-signature offer still awaiting decision.
  const [offer] = await db
    .select({
      id: offers.id,
      status: offers.status,
      esignSubmissionId: offers.esignSubmissionId,
      signatureEnvelopeRefId: offers.signatureEnvelopeRefId,
      candidateId: offers.candidateId,
      expiresAt: offers.expiresAt,
      applicationStatus: applications.status,
    })
    .from(offers)
    .innerJoin(
      applications,
      and(
        eq(applications.id, offers.applicationId),
        eq(applications.workspaceId, offers.workspaceId),
      ),
    )
    .where(
      and(
        eq(offers.workspaceId, session.workspaceId),
        eq(offers.applicationId, input.applicationId),
        eq(offers.candidateId, session.candidateId),
        eq(offers.status, "sent"),
        eq(applications.status, "active"),
      ),
    )
    .orderBy(desc(offers.createdAt))
    .limit(1);

  if (!offer || !offer.esignSubmissionId || !offer.signatureEnvelopeRefId) {
    return { ok: false, error: t("noOfferWaiting") };
  }
  if (offerHasExpired(offer.expiresAt)) {
    return { ok: false, error: t("offerExpired") };
  }

  const [recipient] = await db
    .select({
      providerRecipientId: signatureRecipients.providerRecipientId,
      email: signatureRecipients.email,
      clientUserId: signatureRecipients.clientUserId,
      status: signatureRecipients.status,
    })
    .from(signatureRecipients)
    .where(
      and(
        eq(signatureRecipients.workspaceId, session.workspaceId),
        eq(signatureRecipients.envelopeId, offer.signatureEnvelopeRefId),
      ),
    )
    .orderBy(asc(signatureRecipients.routingOrder))
    .limit(1);

  if (!recipient) {
    return { ok: false, error: t("esignUnavailable") };
  }
  const alreadySigned = { ok: false, error: t("offerAlreadySigned"), signed: true } as const;
  if (recipient.status === "completed") return alreadySigned;

  const ctx = await freshEsignContext(session.workspaceId);
  if (!ctx) {
    return { ok: false, error: t("esignUnavailable") };
  }

  let submission;
  try {
    submission = await getSubmission(ctx, offer.esignSubmissionId);
  } catch (error) {
    log.warn({ error, offerId: offer.id }, "Could not refresh DocuSeal signing session");
    return { ok: false, error: t("esignTemporarilyUnavailable") };
  }

  if (String(submission.id) === offer.esignSubmissionId && submissionIsSigned(submission)) {
    await recordSignature(session.workspaceId, offer.signatureEnvelopeRefId);
    return alreadySigned;
  }

  if (
    String(submission.id) !== offer.esignSubmissionId ||
    ["archived", "declined", "expired"].includes(
      submission.status?.toLowerCase() ?? "",
    )
  ) {
    return { ok: false, error: t("offerNoLongerWaiting") };
  }

  // Correlate with provider-owned submitter fields and the local recipient row.
  // Submission metadata is intentionally not used as identity.
  // The signer may have been created for a duplicate profile that was merged
  // into this candidate afterwards. DocuSeal keeps the duplicate's id as
  // external_id, so a recorded id counts when this candidate is the one it was
  // merged into. Nothing else widens access: the offer itself is already
  // bound to the signed-in candidate above.
  const recordedIds = new Set(
    [recipient.clientUserId, ...submission.submitters.map((s) => s.external_id)].filter(
      (id): id is string => Boolean(id),
    ),
  );
  const ownIds = new Set<string>([session.candidateId]);
  for (const id of recordedIds) {
    if (ownIds.has(id)) continue;
    if ((await resolveMergedCandidateId(session.workspaceId, id)) === session.candidateId) {
      ownIds.add(id);
    }
  }
  const signer = submission.submitters.find(
    (candidate) =>
      String(candidate.id) === recipient.providerRecipientId &&
      candidate.external_id != null &&
      ownIds.has(candidate.external_id) &&
      candidate.email?.toLowerCase() === recipient.email.toLowerCase() &&
      (!recipient.clientUserId || ownIds.has(recipient.clientUserId)),
  );
  const signingUrl = signerSigningUrl(ctx.baseUrl, signer);
  if (!signingUrl) {
    return { ok: false, error: t("esignUnavailable") };
  }
  return { ok: true, signingUrl };
}

/**
 * Called by the offer card while a DocuSeal signature waits for its webhook:
 * reconcile the signature request and say where it stands. "resolved" means the
 * offer is no longer waiting for an answer.
 */
export async function checkOfferSignatureAction(input: {
  applicationId: string;
}): Promise<
  { ok: true; state: OfferSignatureState | "resolved" } | { ok: false; error: string }
> {
  const t = await getTranslations("server.portal.actions");
  const cookieStore = await cookies();
  const token = cookieStore.get(PORTAL_SESSION_COOKIE)?.value;
  const session = token ? await resolvePortalSession(token) : null;
  if (!session) return { ok: false, error: t("sessionExpired") };

  const latestOffer = async () => {
    const [offer] = await db
      .select({
        id: offers.id,
        status: offers.status,
        esignSubmissionId: offers.esignSubmissionId,
        signatureEnvelopeRefId: offers.signatureEnvelopeRefId,
      })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, session.workspaceId),
          eq(offers.applicationId, input.applicationId),
          eq(offers.candidateId, session.candidateId),
        ),
      )
      .orderBy(desc(offers.createdAt))
      .limit(1);
    return offer;
  };

  let offer = await latestOffer();
  if (!offer) return { ok: false, error: t("noOfferWaiting") };
  if (offer.status === "sent" && offer.signatureEnvelopeRefId) {
    const allowed = await passesPortalRateLimit(`offer-signature:${session.candidateId}`, [
      { limit: 30, windowMs: 60_000 },
    ]);
    if (!allowed) return { ok: true, state: "unknown" };
    // Loaded here: it pulls in the whole decision and document pipeline, which
    // the sign-in actions in this file do not need.
    const { reconcileEnvelopeNow } = await import("@/lib/esign/reconcile");
    await reconcileEnvelopeNow(session.workspaceId, offer.signatureEnvelopeRefId);
    offer = await latestOffer();
  }
  if (!offer || offer.status !== "sent") {
    revalidatePath(`/portal/applications/${input.applicationId}`);
    return { ok: true, state: "resolved" };
  }
  return { ok: true, state: await readOfferSignatureState(session.workspaceId, offer) };
}
