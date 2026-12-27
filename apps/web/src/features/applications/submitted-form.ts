import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";
import type { getPublicJobApplicationContext } from "@/features/applications/data";
import { formVersion } from "@/features/applications/drafts/content";
import { SELF_ID_CONSENT_FIELD, parseSelfIdAnswers } from "@/features/compliance/self-id-form";
import { getServerLogger } from "@/lib/logger";
import {
  createApplicationFormSchema,
  createCandidateEducationEntrySchema,
  createCandidateExperienceEntrySchema,
  type ApplicationFormValues,
  validateApplicationQuestionAnswers,
  type ValidationTranslate,
} from "@/lib/validations/applications";

/**
 * What the hosted form and the portal form share when they are sent: the job's
 * rules for every section, the questions, the voluntary answers, the version of
 * the form and the consent.
 */

export type ApplyJobActionState = {
  status: "idle" | "success" | "error";
  message?: string;
  /** The new application, for a signed-in candidate. */
  applicationId?: string;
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

function refused(state: Omit<ApplyJobActionState, "status">) {
  return { ok: false as const, state: { status: "error" as const, ...state } };
}

export async function readApplicationForm(
  formData: FormData,
  jobContext: Pick<
    NonNullable<Awaited<ReturnType<typeof getPublicJobApplicationContext>>>,
    "workspaceId" | "applicationConfig" | "selfIdForm"
  > & {
    /** The form as the page showed it, when the rules checked here were relaxed. */
    formVersionConfig?: Parameters<typeof formVersion>[0];
  },
  { t, tValidation }: { t: ValidationTranslate; tValidation: ValidationTranslate },
) {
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
        getServerLogger()
          .child({ component: "application-form" })
          .warn({ err: error }, "Ignoring malformed skills field on application form");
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
    return refused({
      message: t("reviewFields"),
      fieldErrors: split.fieldErrors,
      educationErrors: split.educationErrors,
      experienceErrors: split.experienceErrors,
    });
  }

  const questionErrors = validateApplicationQuestionAnswers(
    parsed.data.questionAnswers,
    jobContext.applicationConfig.questions,
    tValidation,
  );

  if (Object.keys(questionErrors).length > 0) {
    return refused({
      message: t("reviewFields"),
      questionErrors,
    });
  }

  // Voluntary self-identification: stored apart from the application, and only
  // read here so a bad answer is reported before anything is created.
  const selfId = jobContext.selfIdForm
    ? parseSelfIdAnswers(jobContext.selfIdForm, (field) => formData.get(field))
    : null;
  if (selfId && !selfId.ok) {
    return refused({
      message: t("reviewFields"),
      selfIdErrors: {
        [selfId.field ?? SELF_ID_CONSENT_FIELD]: [
          selfId.error === "consentRequired" ? t("selfId.consentRequired") : t("selfId.invalidAnswer"),
        ],
      },
    });
  }

  // Sent by the hosted form. A page opened before the job or the privacy text
  // changed must not submit what was written for the old one.
  const version = formData.get("formVersion");
  if (
    typeof version === "string" &&
    version &&
    version !== formVersion(
      jobContext.formVersionConfig ?? jobContext.applicationConfig,
      jobContext.applicationConfig.consentText,
    )
  ) {
    return refused({ message: t("formChanged") });
  }

  const consentGiven = formData.get("consentGiven") === "true";
  const [settings] = await db
    .select({ legalConfigured: workspaceSettings.legalConfigured })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, jobContext.workspaceId))
    .limit(1);
  if (settings?.legalConfigured && !consentGiven) {
    return refused({
      message: t("failures.consentRequired"),
    });
  }

  const data: ApplicationFormValues = parsed.data;
  return { ok: true as const, data, selfId, consentGiven };
}
