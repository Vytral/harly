"use server";

import { cookies, headers } from "next/headers";
import { createElement } from "react";
import { and, eq, asc, count, desc, gt } from "drizzle-orm";
import { z } from "zod";
import { getLocale, getTranslations } from "@/i18n/server";

import {
  applications,
  db,
  jobs,
  offers,
  signatureRecipients,
  candidatePortalMagicLinks,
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
import { getPortalAuthMethods } from "@/lib/portal-auth-methods";
import { findActiveCandidateByEmail } from "@/lib/portal-credentials";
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
import { freshEsignContext, getSubmission } from "@/lib/esign/client";
import { signerSigningUrl } from "@/lib/esign/offer-signing";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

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
  );
}

export async function sendPortalMagicLinkAction(
  email: string,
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

  // Limit delivery per recipient as well as token creation. Replacing an
  // unconsumed token alone does not stop an unauthenticated caller from
  // repeatedly sending branded mail.
  const [recent] = await db
    .select({ count: count() })
    .from(candidatePortalMagicLinks)
    .where(
      and(
        eq(candidatePortalMagicLinks.workspaceId, workspaceId),
        eq(candidatePortalMagicLinks.email, parsed.data),
        gt(
          candidatePortalMagicLinks.createdAt,
          new Date(Date.now() - 15 * 60_000),
        ),
      ),
    );
  if ((recent?.count ?? 0) >= 3) {
    return { ok: true };
  }

  try {
    // Only an existing candidate gets a link. An address nobody applied with
    // answers exactly like one that did, so the form cannot be used to find out
    // who has applied; a candidate record is created when someone applies.
    const candidate = await findActiveCandidateByEmail(workspaceId, parsed.data);
    if (!candidate) return { ok: true };
    const token = await createMagicLinkToken(workspaceId, parsed.data);
    const appUrl = getHarlyPublicOrigin();
    const url = `${appUrl}/portal/magic?token=${token}`;

    // Development only: print the link instead of mailing it when no sender
    // is configured or the address is on a reserved test domain (RFC 2606),
    // so demo candidates can sign in locally without real mail going out.
    // magicLinkDelivery() never returns "log" in production.
    const sender = await getWorkspaceEmailSender(workspaceId);
    const delivery = magicLinkDelivery({
      nodeEnv: process.env.NODE_ENV,
      hasSender: Boolean(sender),
      email: parsed.data,
    });
    if (delivery === "send" && sender) {
      await sender.send({
        to: parsed.data,
        subject: portalMagicLinkSubject(candidate?.preferredEmailLocale),
        react: createElement(PortalMagicLinkEmail, {
          candidateName: candidate?.firstName,
          loginUrl: url,
          locale: candidate?.preferredEmailLocale,
        }),
      });
    } else if (delivery === "log") {
      console.info(`[portal] Magic link for ${parsed.data}: ${url}`);
    } else {
      // Production without a working sender: nothing was delivered, so do not
      // claim it was.
      log.error(
        { workspaceId },
        "Portal magic link not delivered: no email sender is configured",
      );
      return { ok: false, error: t("sendLinkFailed") };
    }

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
    const validation = validatePortalApplication({
      workspaceId: session.workspaceId,
      resumeRequired:
        applicationConfig.sections.profile.resume.visibility === "required",
      resumeKey: input.resumeKey,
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
        resume: input.resumeKey
          ? {
              key: input.resumeKey,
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
}): Promise<{ ok: true; signingUrl: string } | { ok: false; error: string }> {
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

  if (
    String(submission.id) !== offer.esignSubmissionId ||
    ["completed", "archived", "declined", "expired"].includes(
      submission.status?.toLowerCase() ?? "",
    )
  ) {
    return { ok: false, error: t("offerNoLongerWaiting") };
  }

  // Correlate with provider-owned submitter fields and the local recipient row.
  // Submission metadata is intentionally not used as identity.
  const signer = submission.submitters.find(
    (candidate) =>
      String(candidate.id) === recipient.providerRecipientId &&
      candidate.external_id === session.candidateId &&
      candidate.email?.toLowerCase() === recipient.email.toLowerCase() &&
      (!recipient.clientUserId || recipient.clientUserId === session.candidateId),
  );
  const signingUrl = signerSigningUrl(ctx.baseUrl, signer);
  if (!signingUrl) {
    return { ok: false, error: t("esignUnavailable") };
  }
  return { ok: true, signingUrl };
}
