import { z } from "zod";

/** Most criteria one job can carry: the model is asked about all of them. */
export const MAX_CRITERIA = 30;

export const CRITERION_TYPES = [
  "skill",
  "experience_years",
  "education",
  "language",
  "certification",
  "license_authorization",
  "location_availability",
  "domain_title",
  "custom",
] as const;
export type CriterionInputType = (typeof CRITERION_TYPES)[number];

export const ASSESSED_IN = ["application", "interview", "both"] as const;
export type AssessedIn = (typeof ASSESSED_IN)[number];

const provenanceSchema = z.object({
  sourceType: z.enum(["resume", "job_description", "application_qa", "candidate_profile"]),
  section: z.enum(["experience", "education", "skills", "summary", "certifications", "languages", "header", "other"]).optional(),
  rawText: z.string().max(20_000),
  charStart: z.number().int().nonnegative().optional(),
  charEnd: z.number().int().nonnegative().optional(),
  lineIndex: z.number().int().nonnegative().optional(),
  blockId: z.string().max(200).optional(),
  pageNumber: z.number().int().positive().optional(),
});

const anchorSchema = z.string().trim().max(300);

export const evaluationCriterionInputSchema = z.strictObject({
  /** Stable across versions. Generated from the label when left out. */
  key: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9:_-]*$/i).optional(),
  label: z.string().trim().min(1).max(120),
  type: z.preprocess(
    (value) => (value === "experience_duration" ? "experience_years" : value),
    z.enum(CRITERION_TYPES),
  ),
  importance: z.enum(["required", "preferred"]),
  weight: z.number().int().min(1).max(100),
  aliases: z.array(z.string().trim().min(1).max(80)).max(20),
  sourceProvenance: provenanceSchema.optional(),
  minimumValue: z.number().int().min(0).max(50).nullable().optional(),
  /** Explicit education degree rank 1–5 (C2). When set on education criteria, overrides minimumValue-as-rank. */
  minimumEducationLevelRank: z.number().int().min(0).max(5).nullable().optional(),
  // Phase 2 governance (§2.3, §3.4): gates are recruiter-only and explicit.
  // Knockout requires required importance; excluded forces required +
  // knockout semantics (normalized in the action, mirroring applyRecruiterDecision).
  isKnockout: z.boolean().default(false),
  excluded: z.boolean().default(false),
  /** Private guidance for evaluators and the model. */
  description: z.string().trim().max(1000).nullable().optional(),
  isPrivate: z.boolean().optional(),
  assessedIn: z.enum(ASSESSED_IN).optional(),
  anchors: z
    .strictObject({
      "1": anchorSchema.optional(),
      "2": anchorSchema.optional(),
      "3": anchorSchema.optional(),
      "4": anchorSchema.optional(),
    })
    .nullable()
    .optional(),
  /** Id of the job's application question that answers this criterion. */
  questionKey: z.string().trim().min(1).max(100).nullable().optional(),
  /** Accepted so a criterion can be sent back as read; the list order decides. */
  position: z.number().int().nonnegative().optional(),
});

export const criteriaListSchema = z
  .array(evaluationCriterionInputSchema)
  .min(1)
  .max(MAX_CRITERIA)
  .refine(
    (criteria) => {
      const keys = criteria.flatMap((item) => (item.key ? [item.key.toLowerCase()] : []));
      return new Set(keys).size === keys.length;
    },
    { message: "Criterion keys must be unique." },
  );

export const evaluationRubricInputSchema = z.object({
  jobId: z.uuid(),
  criteria: criteriaListSchema,
});

export type EvaluationCriterionInput = z.infer<typeof evaluationCriterionInputSchema>;
export type EvaluationRubricInput = z.infer<typeof evaluationRubricInputSchema>;

export interface EffectiveRubricCriterion {
  key: string;
  label: string;
  type: CriterionInputType;
  importance: EvaluationCriterionInput["importance"];
  weight: number;
  aliases: string[];
  sourceProvenance?: z.infer<typeof provenanceSchema>;
  minimumValue: number | null;
  minimumEducationLevelRank: number | null;
  isKnockout: boolean;
  excluded: boolean;
  description: string | null;
  isPrivate: boolean;
  assessedIn: AssessedIn;
  anchors: Record<string, string> | null;
  questionKey: string | null;
}

/** A key that the engine, the AI and reviews can use for this label. */
export function criterionKeyFrom(value: string): string {
  const slug = value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\+/g, "plus")
    .replace(/#/g, "sharp")
    .replace(/[^a-z0-9:_]+/g, "-")
    .replace(/^[-:_]+|-+$/g, "")
    .slice(0, 70);
  return slug || "criterion";
}

/**
 * Phase 2 governance (§2.3): a knockout without required importance is a
 * caller error. Returns an error message, or null when gates are valid.
 * Rejects explicitly rather than silently coercing so recruiters see why.
 */
export function validateRubricGates(
  criteria: EvaluationCriterionInput[],
  t: (key: string, values: { key: string }) => string,
): string | null {
  const invalid = findInvalidGate(criteria);
  return invalid ? t("knockoutNeedsRequired", { key: invalid.key ?? invalid.label }) : null;
}

export function findInvalidGate(criteria: EvaluationCriterionInput[]) {
  return criteria.find(
    (criterion) => !criterion.excluded && criterion.isKnockout && criterion.importance !== "required",
  );
}

/**
 * Maps validated input to effective persistence semantics, mirroring the
 * engine (criteria-builder rubric path, §3.4): an excluded constraint forces
 * required importance + knockout.
 */
export function toEffectiveCriterion(criterion: EvaluationCriterionInput): EffectiveRubricCriterion {
  const excluded = criterion.excluded;
  // C2: education rank may arrive as minimumEducationLevelRank or minimumValue.
  // Fold into minimumValue so the existing DB column carries the rank — no migration.
  const educationRank =
    criterion.type === "education"
      ? (criterion.minimumEducationLevelRank ?? criterion.minimumValue ?? null)
      : null;
  const anchors = Object.fromEntries(
    Object.entries(criterion.anchors ?? {}).filter((entry): entry is [string, string] => Boolean(entry[1])),
  );
  return {
    key: criterion.key ?? generatedKey(criterion),
    label: criterion.label,
    type: criterion.type,
    importance: excluded ? "required" : criterion.importance,
    weight: criterion.weight,
    aliases: criterion.aliases,
    sourceProvenance: criterion.sourceProvenance,
    minimumValue: criterion.type === "education" ? educationRank : (criterion.minimumValue ?? null),
    minimumEducationLevelRank: educationRank,
    isKnockout: excluded || criterion.isKnockout,
    excluded,
    description: criterion.description || null,
    isPrivate: criterion.isPrivate ?? false,
    assessedIn: criterion.assessedIn ?? "both",
    anchors: Object.keys(anchors).length > 0 ? anchors : null,
    questionKey: criterion.questionKey ?? null,
  };
}

/**
 * Keys travel where labels must not (events, exports), so a private criterion's
 * generated key does not spell its label out.
 */
function generatedKey(item: EvaluationCriterionInput): string {
  if (!item.isPrivate) return criterionKeyFrom(item.label);
  let hash = 0x811c9dc5;
  for (const char of item.label) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return `private-${hash.toString(16).padStart(8, "0")}`;
}

/** Effective criteria with a unique key each; keys already given are kept. */
export function toEffectiveCriteria(criteria: EvaluationCriterionInput[]): EffectiveRubricCriterion[] {
  const taken = new Set(criteria.flatMap((item) => (item.key ? [item.key.toLowerCase()] : [])));
  return criteria.map((item) => {
    if (item.key) return toEffectiveCriterion(item);
    const base = generatedKey(item);
    let key = base;
    for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
    taken.add(key);
    return toEffectiveCriterion({ ...item, key });
  });
}
