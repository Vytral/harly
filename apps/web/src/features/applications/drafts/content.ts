import { z } from "zod";

import type { JobApplicationConfig } from "@/features/jobs/config";

/**
 * What an application draft may hold, wherever it is kept. This is an allowlist:
 * voluntary self-identification, consents, the photo, CAPTCHA tokens and
 * anything not named here cannot be part of a draft.
 */

export const DRAFT_TEXT_FIELDS = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "address",
  "headline",
  "linkedinUrl",
  "githubUrl",
  "websiteUrl",
] as const;
export type DraftTextField = (typeof DRAFT_TEXT_FIELDS)[number];

const line = z.string().max(500);
const long = z.string().max(10_000);
const optionalLine = line.optional();

const entry = {
  id: z.string().max(100),
  startDate: optionalLine,
  endDate: optionalLine,
  description: long.optional(),
};

const contentSchema = z.object({
  fields: z.object(
    Object.fromEntries(DRAFT_TEXT_FIELDS.map((field) => [field, optionalLine])) as Record<
      DraftTextField,
      typeof optionalLine
    >,
  ),
  answers: z.record(z.string().max(100), long),
  education: z
    .array(z.object({ ...entry, school: optionalLine, degree: optionalLine, field: optionalLine }))
    .max(20),
  experience: z
    .array(
      z.object({
        ...entry,
        company: optionalLine,
        title: optionalLine,
        location: optionalLine,
        current: z.boolean().optional(),
      }),
    )
    .max(30),
  resume: z
    .object({
      key: z.string().max(600),
      fileUrl: z.string().max(2000),
      fileName: z.string().max(300),
      fileType: z.string().max(150),
      fileSize: z.number().int().positive(),
    })
    .optional(),
  /** Read from the resume, accepted by the person. */
  skills: z.array(z.string().max(100)).max(100).optional(),
  experienceYears: z.number().min(0).max(80).optional(),
  fromResume: z.array(z.enum(DRAFT_TEXT_FIELDS)).max(DRAFT_TEXT_FIELDS.length).optional(),
  /** A signed-in candidate chose not to send the resume on their profile. */
  skipProfileResume: z.boolean().optional(),
  /** The form as it was when this was typed. */
  form: z.object({
    questions: z.record(z.string().max(100), z.string().max(20)),
    required: z.array(z.string().max(100)).max(200),
    consent: z.string().max(20),
  }),
});

export type DraftContent = z.infer<typeof contentSchema>;
export type DraftForm = DraftContent["form"];

export const DRAFT_MAX_BYTES = 100_000;

/** Unknown keys are dropped; anything malformed or oversized is refused. */
export function parseDraftContent(input: unknown): DraftContent | null {
  const parsed = contentSchema.safeParse(input);
  if (!parsed.success) return null;
  return JSON.stringify(parsed.data).length > DRAFT_MAX_BYTES ? null : parsed.data;
}

/** Change detection, not security. */
function fingerprint(value: unknown): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(value)) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function describeForm(
  config: Pick<JobApplicationConfig, "questions" | "sections" | "profileLinks" | "resumeRequired">,
  consentText: string,
): DraftForm {
  const required: string[] = [];
  const sections = config.sections;
  for (const [key, field] of [
    ["phone", sections.personal.phone],
    ["address", sections.personal.address],
    ["headline", sections.personal.headline],
    ["photoUrl", sections.personal.photo],
    ["educationEntries", sections.profile.education],
    ["experienceEntries", sections.profile.experience],
    ["coverLetter", sections.details.coverLetter],
  ] as const) {
    if (field.visibility === "required") required.push(key);
  }
  if (config.resumeRequired && sections.profile.resume.visibility !== "disabled") required.push("resume");
  for (const link of ["linkedin", "github", "website"] as const) {
    if (config.profileLinks[link].enabled && config.profileLinks[link].required) required.push(`${link}Url`);
  }
  const questions: Record<string, string> = {};
  for (const question of config.questions) {
    if (question.type === "info") continue;
    if (question.required) required.push(question.id);
    questions[question.id] = fingerprint([
      question.type,
      question.label,
      question.description ?? "",
      question.options ?? [],
    ]);
  }
  return { questions, required, consent: fingerprint(consentText) };
}

/** One value for "the form as shown"; a submission carrying another one is stale. */
export function formVersion(
  config: Parameters<typeof describeForm>[0],
  consentText: string,
): string {
  return fingerprint(describeForm(config, consentText));
}

export type DraftChanges = {
  /** Questions that were answered and are worded differently now; their answers were dropped. */
  changedQuestions: string[];
  /** Answers to questions that are no longer asked. */
  removedAnswers: number;
  /** Field names and question ids that are required now and were not. */
  newRequired: string[];
  consentChanged: boolean;
};

/**
 * What of a draft still fits the form as it is now. Answers to consent questions
 * are never kept, and nothing written for another wording is carried over.
 */
export function reconcileDraft(
  content: DraftContent,
  config: Parameters<typeof describeForm>[0],
  consentText: string,
): { content: DraftContent; changes: DraftChanges } {
  const current = describeForm(config, consentText);
  const answers: Record<string, string> = {};
  const changedQuestions: string[] = [];
  let removedAnswers = 0;
  for (const [id, value] of Object.entries(content.answers)) {
    if (!value) continue;
    if (id === "coverLetter") {
      if (config.sections.details.coverLetter.visibility !== "disabled") answers[id] = value;
      continue;
    }
    const question = config.questions.find((item) => item.id === id);
    if (!question) removedAnswers += 1;
    else if (question.type === "consent" || question.type === "info") continue;
    else if (content.form.questions[id] !== current.questions[id]) changedQuestions.push(question.label);
    else answers[id] = value;
  }
  return {
    content: { ...content, answers },
    changes: {
      changedQuestions,
      removedAnswers,
      newRequired: current.required.filter((name) => !content.form.required.includes(name)),
      consentChanged: content.form.consent !== current.consent,
    },
  };
}

export const hasChanges = (changes: DraftChanges) =>
  changes.changedQuestions.length > 0 ||
  changes.removedAnswers > 0 ||
  changes.newRequired.length > 0 ||
  changes.consentChanged;

/** Nothing worth keeping yet. */
export function isEmptyDraft(content: DraftContent): boolean {
  return (
    !content.resume &&
    content.education.length === 0 &&
    content.experience.length === 0 &&
    !Object.values(content.fields).some((value) => value?.trim()) &&
    !Object.values(content.answers).some((value) => value.trim())
  );
}

/** Answers to consent questions, and to information blocks, never enter a draft. */
export function draftableAnswers(
  answers: Record<string, string>,
  questions: JobApplicationConfig["questions"],
): Record<string, string> {
  const excluded = new Set(
    questions.filter((q) => q.type === "consent" || q.type === "info").map((q) => q.id),
  );
  return Object.fromEntries(
    Object.entries(answers).filter(([id, value]) => value && !excluded.has(id)),
  );
}
