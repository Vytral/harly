import { ApiError } from "@harly/api";

import {
  createPublicApplication,
  getPublicJobApplicationContext,
  type PublicApplicationFailureCode,
} from "@/features/applications/data";
import {
  createApplicationFormSchema,
  validateApplicationQuestionAnswers,
} from "@/lib/validations/applications";
import { resolvePublicWorkspace } from "@/server/api/public";
import { readJsonBody } from "@/server/api/body";
import { clientIp, enforceRateLimit } from "@/server/api/ratelimit";
import { verifyCaptchaToken } from "@/lib/captcha";
import { enforceApplyThrottles } from "@/features/applications/throttle";
import { HONEYPOT_FIELD, isHoneypotTripped } from "@/lib/honeypot";
import { negotiateLocale } from "@/i18n/negotiate";
import { translatorFor } from "@/i18n/translator";
import { getCareerSiteLocale } from "@/features/career-page/site-locale";
import { apiOk, corsPreflight, withApi } from "@/server/api/respond";

export const runtime = "nodejs";
export const maxDuration = 60;

type Context = { params: Promise<{ slug: string }> };

/**
 * What a failed application tells an anonymous caller. Only states they can act
 * on get their own status; a duplicate is NOT one of them (see the handler):
 * answering "you already applied" would tell anyone which email addresses have.
 */
function failureToApiError(
  code: Exclude<PublicApplicationFailureCode, "alreadyApplied" | "duplicateApplication">,
  message: string,
): ApiError {
  switch (code) {
    case "jobUnavailable":
      return ApiError.notFound(message);
    case "resumeRequired":
    case "resumeInvalid":
    case "consentRequired":
      return ApiError.unprocessable(message);
    case "candidateBeingCreated":
    case "notAccepting":
      return ApiError.conflict(message);
  }
}

/**
 * POST /api/public/v1/jobs/{slug}/applications , submit an application from a
 * custom form or the embed widget. CORS-open; rate-limited + honeypot-guarded.
 *
 * Responses: 201 received (also when the email had already applied, so the
 * endpoint never reveals that), 404 unknown or closed job, 422 invalid input
 * (with `details` per field), 409 the job cannot take applications right now,
 * 403 failed verification, 429 rate limited.
 */
export const POST = withApi(
  async (request, context) => {
    const remoteIp = clientIp(request);
    await enforceRateLimit(`public:apply:${remoteIp}`, {
      limit: 10,
      windowMs: 60_000,
    });

    const { slug } = await (context as Context).params;
    const workspace = await resolvePublicWorkspace(
      request,
      "applications:write",
    );

    // Anonymous endpoint: cap the body before it is buffered (rich answers,
    // education and experience entries fit comfortably in 1 MB).
    const body = (await readJsonBody(request, 1_000_000)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== "object") {
      throw ApiError.badRequest("Expected a JSON body.");
    }

    // Honeypot: real users never fill this hidden field.
    if (isHoneypotTripped(body[HONEYPOT_FIELD])) {
      throw ApiError.badRequest("Rejected.");
    }

    const jobContext = await getPublicJobApplicationContext({
      jobSlug: slug,
      workspaceSlug: workspace.slug,
    });
    if (!jobContext) {
      throw ApiError.notFound("Job not available.");
    }

    // Validate before the challenge: a CAPTCHA token works once, so spending it
    // on a request that is then refused for a typo would waste the token.
    // Field messages are shown to the applicant (the embed widget prints
    // them next to the fields), so they use the career site's language.
    const tValidation = translatorFor(
      await getCareerSiteLocale(workspace.slug),
      "server.applications.validation",
    );
    const schema = createApplicationFormSchema(jobContext.applicationConfig, tValidation);
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw ApiError.unprocessable(
        "Validation failed.",
        parsed.error.flatten().fieldErrors,
      );
    }

    const questionErrors = validateApplicationQuestionAnswers(
      parsed.data.questionAnswers,
      jobContext.applicationConfig.questions,
      tValidation,
    );
    if (Object.keys(questionErrors).length > 0) {
      throw ApiError.unprocessable("Some answers are invalid.", questionErrors);
    }

    const consentGiven = body.consentGiven === true;
    if (jobContext.applicationConfig.legalConfigured && !consentGiven) {
      throw ApiError.unprocessable(
        "You must agree to the privacy policy to submit your application.",
      );
    }

    // Anti-bot: the public apply API is the documented custom-form / embed
    // entrypoint, so the CAPTCHA challenge MUST be enforced here too (not
    // only in the Server Action). When a global secret is configured this is
    // mandatory for every workspace; the token is supplied by the embed widget.
    // `captchaToken` is the current key; `turnstileToken` stays accepted so
    // older embedded widgets keep working.
    const token = body.captchaToken ?? body.turnstileToken;
    const tokenStr =
      typeof token === "string" && token.length > 0 ? token : null;
    const captchaOk = await verifyCaptchaToken(
      tokenStr,
      workspace.workspaceId,
      remoteIp,
    );
    if (!captchaOk) {
      throw ApiError.forbidden(
        "Verification failed. Complete the challenge and try again.",
      );
    }

    // After the challenge, so only a verified caller spends the per-address and
    // per-job budgets: the confirmation email must not be sprayable at
    // arbitrary addresses, and one posting cannot be flooded.
    await enforceApplyThrottles(
      workspace.workspaceId,
      slug,
      parsed.data.email,
    );

    // The candidate's language for their first email: an explicit `locale`, else
    // the browser's Accept-Language.
    const requestedLanguage =
      typeof body.locale === "string" && body.locale.trim()
        ? body.locale
        : request.headers.get("accept-language");
    const locale = requestedLanguage ? negotiateLocale(requestedLanguage) : null;

    const result = await createPublicApplication(
      { jobSlug: slug, workspaceSlug: workspace.slug },
      parsed.data,
      {
        channel: "public_api",
        consent: {
          given: consentGiven,
          ipAddress: remoteIp,
          userAgent: request.headers.get("user-agent"),
        },
        locale,
      },
    );
    if (!result.ok) {
      if (result.code === "alreadyApplied" || result.code === "duplicateApplication") {
        // Indistinguishable from a first application.
        return apiOk(
          { received: true, message: "Application received." },
          { cors: true, status: 201 },
        );
      }
      throw failureToApiError(result.code, result.message);
    }

    return apiOk(
      { received: true, message: "Application received." },
      { cors: true, status: 201 },
    );
  },
  { cors: true },
);

export function OPTIONS() {
  return corsPreflight();
}
