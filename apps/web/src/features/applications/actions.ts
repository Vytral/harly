"use server";

import { createLogger } from "@/lib/logger";
import { promisedResponseDays } from "@/features/applications/response-promise";
import {
  ATTRIBUTION_FIELD_PREFIX,
  readAttribution,
  resolveApplicationSource,
} from "@/lib/application-attribution";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { getLocale, getTranslations } from "@/i18n/server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { after } from "next/server";

import { isDemoMode } from "@harly/config";
import { createPublicApplication } from "@/features/applications/data";
import {
  readApplicationForm,
  type ApplyJobActionState,
} from "@/features/applications/submitted-form";
import {
  CAPTCHA_RESPONSE_FIELDS,
  verifyCaptchaToken,
} from "@/lib/captcha";
import { HONEYPOT_FIELD, isHoneypotTripped } from "@/lib/honeypot";
import { clientIp, enforceRateLimit } from "@/server/api/ratelimit";
import { getPublicJobApplicationContext } from "@/features/applications/data";
import { storage } from "@/lib/storage";
import { extractResumeText } from "@/lib/resume/extract-text";
import {
  jsonResumeToAutofillFields,
  parseJsonResume,
} from "@/lib/resume/json-resume";
import {
  isWorkspaceStorageKey,
  maxResumeFileSize,
} from "@/lib/storage-validation";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { parseResumeWithAI } from "@/lib/ai/surfaces/parse-resume";
import { getServerLogger } from "@/lib/logger";
import { enforceApplyThrottles } from "@/features/applications/throttle";
import { clearDraftsAfterSubmit } from "@/features/applications/drafts/submitted";
import { recordSelfIdentification } from "@/features/compliance/self-id-store";

const aiParseLogger = getServerLogger().child({ component: "public-ai-parse" });
import {
  extractResumeAutofillFields,
  type ResumeAutofillFields,
} from "@/features/applications/resume-autofill";

const log = createLogger("application-actions");

const PARSE_LIMIT = 5;
const PARSE_WINDOW_MS = 60_000;
/**
 * Anonymous AI parses are paid for by the employer. Cap them per workspace per
 * day; beyond the cap the free heuristic parser is used instead.
 */
const PUBLIC_AI_PARSE_DAILY_CAP = 300;
const PUBLIC_AI_PARSE_WINDOW_MS = 24 * 60 * 60 * 1000;

export type ParseResumeResult =
  | {
      ok: true;
      fields: ResumeAutofillFields;
      /** Who read the file: an AI provider, or Harly's own text rules. */
      readBy: "ai" | "rules";
    }
  | { ok: false };

/**
 * Parse an already-uploaded resume (by storage key) into autofill fields.
 * Public , runs during the unauthenticated apply flow , so it only ever reads
 * a resume that is namespaced to the job's workspace.
 */
export async function parseResumeAction(input: {
  key: string;
  fileName?: string;
  jobSlug?: string;
  workspaceSlug?: string;
  /** The candidate asked for their file not to go to an AI provider. */
  withoutAi?: boolean;
}): Promise<ParseResumeResult> {
  const key = typeof input?.key === "string" ? input.key : "";

  if (key.includes("..")) {
    return { ok: false };
  }

  // Rate-limit by IP to prevent API key drain.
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
    await enforceRateLimit(`public:resume-parse:${ip}`, {
      limit: PARSE_LIMIT,
      windowMs: PARSE_WINDOW_MS,
    });
  } catch {
    return { ok: false };
  }

  const jobContext = input.jobSlug
    ? await getPublicJobApplicationContext({
        jobSlug: input.jobSlug,
        workspaceSlug: input.workspaceSlug,
      })
    : null;
  if (
    !jobContext ||
    !isWorkspaceStorageKey(jobContext.workspaceId, key, "resumes")
  ) {
    return { ok: false };
  }

  try {
    const buffer = await storage.read(key);

    if (buffer.byteLength === 0 || buffer.byteLength > maxResumeFileSize) {
      return { ok: false };
    }

    const jsonResume = parseJsonResume(buffer);
    if (jsonResume) {
      return { ok: true, fields: jsonResumeToAutofillFields(jsonResume), readBy: "rules" };
    }

    const fileName = input.fileName ?? key.split("/").pop() ?? "resume";
    const { text } = await extractResumeText({ buffer, fileName });

    if (!text.trim()) {
      return { ok: false };
    }

    // Resolve the job's workspace for keyword hints and (if enabled) its AI key.
    // Note: this runs in the public apply flow , the employer opts into AI and
    // bears the cost. Abuse hardening (rate-limit / Turnstile) is tracked separately.
    const jobKeywords = jobContext.keywords;
    let aiConfig: Awaited<ReturnType<typeof getWorkspaceAiConfig>> = null;

    // Public demo: this path is anonymous (no demo session, no Turnstile), so
    // keep it on the heuristic parser rather than the platform demo key.
    aiConfig =
      isDemoMode() || input.withoutAi ? null : await getWorkspaceAiConfig(jobContext.workspaceId);

    if (aiConfig) {
      try {
        await enforceRateLimit(
          `public:resume-parse-ai:${jobContext.workspaceId}`,
          { limit: PUBLIC_AI_PARSE_DAILY_CAP, windowMs: PUBLIC_AI_PARSE_WINDOW_MS },
        );
      } catch {
        // Over the daily budget: degrade to the heuristic parser, not an error.
        aiConfig = null;
      }
    }

    if (aiConfig) {
      const startedAt = Date.now();
      let ok = false;
      try {
        const fields = await parseResumeWithAI(aiConfig, text, jobKeywords, {
          workspaceId: jobContext.workspaceId,
        });
        ok = true;
        return { ok: true, fields, readBy: "ai" };
      } catch (error) {
        // Fall back to the heuristic , AI failures must never break apply.
        log.error({ err: error }, "AI resume parse failed; using heuristic");
      } finally {
        // Attribution for the employer's public AI spend (IA-09): who consumed
        // the key, on which job, via which provider/model, and how long it took.
        // Deferred so it never delays the apply response.
        after(() => {
          aiParseLogger.info(
            {
              workspaceId: jobContext.workspaceId,
              ip,
              jobSlug: input.jobSlug,
              fileName,
              provider: aiConfig?.provider,
              modelId: aiConfig?.modelId,
              ok,
              durationMs: Date.now() - startedAt,
            },
            "public resume AI parse",
          );
        });
      }
    }

    const fields = extractResumeAutofillFields({ fileName, text, jobKeywords });
    return { ok: true, fields, readBy: "rules" };
  } catch (error) {
    log.error({ err: error }, "Failed to parse resume");
    return { ok: false };
  }
}

export type { ApplyJobActionState };

export async function submitApplicationAction(
  input: { jobSlug: string; workspaceSlug?: string },
  _previousState: ApplyJobActionState,
  formData: FormData,
): Promise<ApplyJobActionState> {
  const t = await getTranslations("server.applications.actions");
  const tValidation = await getTranslations("server.applications.validation");
  const jobContext = await getPublicJobApplicationContext({ ...input, locale: await getLocale() });

  if (!jobContext) {
    return {
      status: "error",
      message: t("jobClosed"),
    };
  }

  // Bot protection , verified against the workspace's active CAPTCHA secret (or
  // the env fallback). A global provider secret makes verification mandatory
  // for every workspace (enforced), consistent with the public apply API. Each
  // vendor widget injects its own hidden response field, so read whichever is
  // present.
  const captchaToken =
    CAPTCHA_RESPONSE_FIELDS.map(
      (field) => formData.get(field) as string | null,
    ).find((value) => value && value.length > 0) ?? null;
  const requestHeaders = await headers();
  const remoteIp = clientIp({
    headers: new Headers({
      "x-forwarded-for": requestHeaders.get("x-forwarded-for") ?? "",
      "x-real-ip": requestHeaders.get("x-real-ip") ?? "",
    }),
  } as Request);

  // Keep the hosted anonymous form aligned with the public API. CAPTCHA is an
  // additional control, but it may be disabled per workspace, so it cannot be
  // the only protection against application spam.
  try {
    await enforceRateLimit(`public:apply:${remoteIp}`, {
      limit: 10,
      windowMs: 60_000,
    });
  } catch {
    return {
      status: "error",
      message: t("tooManyAttempts"),
    };
  }

  if (isHoneypotTripped(formData.get(HONEYPOT_FIELD))) {
    return { status: "error", message: t("botVerificationFailed") };
  }

  const read = await readApplicationForm(formData, jobContext, { t, tValidation });
  if (!read.ok) return read.state;
  const { data, selfId, consentGiven } = read;

  // The challenge is checked last. A CAPTCHA token works once, so spending it
  // before the form was validated would leave the candidate with a dead
  // widget after fixing a typo. (The form resets the widget after any error.)
  const captchaValid = await verifyCaptchaToken(
    captchaToken,
    jobContext.workspaceId,
    remoteIp,
    true,
  );
  if (!captchaValid) {
    return {
      status: "error",
      message: t("botVerificationFailed"),
    };
  }

  // After the challenge, so only a verified caller spends the per-address and
  // per-job budgets: the confirmation email must not be sprayable at arbitrary
  // addresses, and one posting cannot be flooded.
  try {
    await enforceApplyThrottles(
      jobContext.workspaceId,
      input.jobSlug,
      data.email,
    );
  } catch {
    return { status: "error", message: t("tooManyAttempts") };
  }

  try {
    // Where the candidate came from (tracking parameters and referrer carried
    // by the job page's Apply link); unknown values keep "public_form".
    const attribution = readAttribution((name) => formData.get(name), {
      prefix: ATTRIBUTION_FIELD_PREFIX,
      siteHost: getHarlyPublicOrigin(),
    });
    const result = await createPublicApplication(input, data, {
      channel: "public_form",
      source: resolveApplicationSource(attribution),
      attribution,
      consent: {
        given: consentGiven,
        ipAddress: remoteIp,
        userAgent: requestHeaders.get("user-agent") ?? null,
      },
      locale: await getLocale(),
    });

    // An email that already applied (or cannot be used) gets the same answer as
    // a first application, so the form cannot be used to test who has applied.
    const indistinguishable =
      !result.ok &&
      (result.code === "alreadyApplied" || result.code === "duplicateApplication");
    if (!result.ok && !indistinguishable) {
      return {
        status: "error",
        message: t(`failures.${result.code}`),
      };
    }

    await clearDraftsAfterSubmit({
      workspaceId: jobContext.workspaceId,
      jobId: jobContext.id,
      email: data.email,
      handle: formData.get("draftHandle"),
      created: result.ok,
    });

    if (result.ok && selfId?.ok && selfId.demographics) {
      try {
        await recordSelfIdentification({
          workspaceId: jobContext.workspaceId,
          candidateId: result.candidateId,
          demographics: selfId.demographics,
        });
      } catch (error) {
        // The application is in; losing the optional answers must not fail it.
        getServerLogger()
          .child({ component: "public-apply" })
          .error({ err: error }, "Could not store voluntary self-identification");
      }
    }

    // Looked up by job, so a repeated application reads the same. Losing the
    // sentence must not fail an application that is already in.
    const days = await promisedResponseDays(jobContext.workspaceId, jobContext.id).catch((error) => {
      log.error({ err: error }, "Could not read the response time");
      return null;
    });

    revalidatePath("/dashboard/candidates");
    return {
      status: "success",
      message:
        days === null
          ? t("received")
          : `${t("received")} ${t("replyWithin", { company: jobContext.workspaceName, days })}`,
    };
  } catch (error) {
    log.error({ err: error }, "Failed to submit application");

    return {
      status: "error",
      message: t("submitFailed"),
    };
  }
}
