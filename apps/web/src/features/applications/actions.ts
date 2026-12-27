"use server";

import { createLogger } from "@/lib/logger";
import {
  ATTRIBUTION_FIELD_PREFIX,
  readAttribution,
  resolveApplicationSource,
} from "@/lib/application-attribution";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { eq } from "drizzle-orm";
import { getLocale, getTranslations } from "@/i18n/server";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { after } from "next/server";

import { db, workspaceSettings } from "@harly/db";
import { isDemoMode } from "@harly/config";
import { createPublicApplication } from "@/features/applications/data";
import {
  CAPTCHA_RESPONSE_FIELDS,
  verifyCaptchaToken,
} from "@/lib/captcha";
import { HONEYPOT_FIELD, isHoneypotTripped } from "@/lib/honeypot";
import { clientIp, enforceRateLimit } from "@/server/api/ratelimit";
import {
  createApplicationFormSchema,
  createCandidateEducationEntrySchema,
  createCandidateExperienceEntrySchema,
  type ApplicationFormValues,
  validateApplicationQuestionAnswers,
} from "@/lib/validations/applications";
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
import { formVersion } from "@/features/applications/drafts/content";
import { clearDraftsAfterSubmit } from "@/features/applications/drafts/submitted";
import {
  SELF_ID_CONSENT_FIELD,
  parseSelfIdAnswers,
} from "@/features/compliance/self-id-form";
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

export type ApplyJobActionState = {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Partial<Record<keyof ApplicationFormValues, string[]>>;
  questionErrors?: Record<string, string[]>;
  educationErrors?: Record<string, Record<string, string[]>>;
  experienceErrors?: Record<string, Record<string, string[]>>;
  /** Voluntary self-identification problem, keyed by form field. */
  selfIdErrors?: Record<string, string[]>;
};

function parseEntryArray<T>(
  raw: FormDataEntryValue | null,
  schema: {
    safeParse: (
      value: unknown,
    ) => { success: true; data: T } | { success: false };
  },
): T[] {
  if (typeof raw !== "string" || !raw.trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      const result = schema.safeParse(entry);
      return result.success ? [result.data] : [];
    });
  } catch {
    return [];
  }
}

function splitEntryErrors(
  parsed: {
    issues: Array<{ path: PropertyKey[]; message: string }>;
  },
  values: Pick<ApplicationFormValues, "educationEntries" | "experienceEntries">,
) {
  const fieldErrors: Record<string, string[]> = {};
  const educationErrors: Record<string, Record<string, string[]>> = {};
  const experienceErrors: Record<string, Record<string, string[]>> = {};

  for (const issue of parsed.issues) {
    const [root, second, third] = issue.path;
    if (root === "educationEntries" && typeof second === "number") {
      const entryId = values.educationEntries[second]?.id ?? `index:${second}`;
      const field = typeof third === "string" ? third : "_entry";
      educationErrors[entryId] ??= {};
      educationErrors[entryId][field] ??= [];
      educationErrors[entryId][field].push(issue.message);
      continue;
    }
    if (root === "experienceEntries" && typeof second === "number") {
      const entryId = values.experienceEntries[second]?.id ?? `index:${second}`;
      const field = typeof third === "string" ? third : "_entry";
      experienceErrors[entryId] ??= {};
      experienceErrors[entryId][field] ??= [];
      experienceErrors[entryId][field].push(issue.message);
      continue;
    }
    if (typeof root === "string") {
      fieldErrors[root] ??= [];
      fieldErrors[root].push(issue.message);
    }
  }

  return { fieldErrors, educationErrors, experienceErrors };
}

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

  const applicationFormSchema = createApplicationFormSchema(
    jobContext.applicationConfig,
    tValidation,
  );
  const values = {
    firstName: formData.get("firstName"),
    lastName: formData.get("lastName"),
    email: formData.get("email"),
    phone: formData.get("phone"),
    address: formData.get("address"),
    location: formData.get("location"),
    headline: formData.get("headline"),
    photoUrl: formData.get("photoUrl"),
    linkedinUrl: formData.get("linkedinUrl"),
    githubUrl: formData.get("githubUrl"),
    websiteUrl: formData.get("websiteUrl"),
    coverLetter: formData.get("coverLetter"),
    educationEntries: parseEntryArray(
      formData.get("educationEntries"),
      createCandidateEducationEntrySchema(tValidation),
    ),
    experienceEntries: parseEntryArray(
      formData.get("experienceEntries"),
      createCandidateExperienceEntrySchema(tValidation),
    ),
    resumeUrl: formData.get("resumeUrl"),
    resumeKey: formData.get("resumeKey"),
    resumeFileName: formData.get("resumeFileName"),
    resumeFileType: formData.get("resumeFileType"),
    resumeFileSize: formData.get("resumeFileSize"),
    questionAnswers: Object.fromEntries(
      jobContext.applicationConfig.questions.map((question) => [
        question.id,
        String(formData.get(question.id) ?? ""),
      ]),
    ),
    skills: (() => {
      try {
        const raw = formData.get("skills");
        if (typeof raw === "string" && raw.startsWith("[")) {
          return JSON.parse(raw) as string[];
        }
      } catch (error) {
        aiParseLogger.warn({ err: error }, "Ignoring malformed skills field on application form");
      }
      return undefined;
    })(),
    experienceYears: (() => {
      const raw = formData.get("experienceYears");
      if (typeof raw === "string" && raw.trim()) {
        const n = Number(raw);
        if (!isNaN(n) && n >= 0) return n;
      }
      return undefined;
    })(),
  };
  const parsed = applicationFormSchema.safeParse(values);

  if (!parsed.success) {
    const split = splitEntryErrors(parsed.error, values);
    return {
      status: "error",
      message: t("reviewFields"),
      fieldErrors: split.fieldErrors,
      educationErrors: split.educationErrors,
      experienceErrors: split.experienceErrors,
    };
  }

  const questionErrors = validateApplicationQuestionAnswers(
    parsed.data.questionAnswers,
    jobContext.applicationConfig.questions,
    tValidation,
  );

  if (Object.keys(questionErrors).length > 0) {
    return {
      status: "error",
      message: t("reviewFields"),
      questionErrors,
    };
  }

  // Voluntary self-identification: stored apart from the application, and only
  // read here so a bad answer is reported before anything is created.
  const selfId = jobContext.selfIdForm
    ? parseSelfIdAnswers(jobContext.selfIdForm, (field) => formData.get(field))
    : null;
  if (selfId && !selfId.ok) {
    return {
      status: "error",
      message: t("reviewFields"),
      selfIdErrors: {
        [selfId.field ?? SELF_ID_CONSENT_FIELD]: [
          selfId.error === "consentRequired" ? t("selfId.consentRequired") : t("selfId.invalidAnswer"),
        ],
      },
    };
  }

  // Sent by the hosted form. A page opened before the job or the privacy text
  // changed must not submit what was written for the old one.
  const version = formData.get("formVersion");
  if (
    typeof version === "string" &&
    version &&
    version !== formVersion(jobContext.applicationConfig, jobContext.applicationConfig.consentText)
  ) {
    return { status: "error", message: t("formChanged") };
  }

  const consentGiven = formData.get("consentGiven") === "true";
  const [settings] = await db
    .select({ legalConfigured: workspaceSettings.legalConfigured })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, jobContext.workspaceId))
    .limit(1);
  if (settings?.legalConfigured && !consentGiven) {
    return {
      status: "error",
      message: t("failures.consentRequired"),
    };
  }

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
      parsed.data.email,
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
    const result = await createPublicApplication(input, parsed.data, {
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
      email: parsed.data.email,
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

    revalidatePath("/dashboard/candidates");
    return {
      status: "success",
      message: t("received"),
    };
  } catch (error) {
    log.error({ err: error }, "Failed to submit application");

    return {
      status: "error",
      message: t("submitFailed"),
    };
  }
}
