import { z } from "zod";

/** Pure and client-safe shapes of interview kits. */

export const MAX_INTRO_LENGTH = 2000;
export const MAX_QUESTION_LENGTH = 500;
export const MAX_QUESTIONS = 10;
export const MAX_ITEMS = 30;
export const MAX_ITEM_MINUTES = 480;
export const MAX_ITEM_TYPES = 20;

export const kitItemInputSchema = z.object({
  criterionKey: z.string().min(1).max(200),
  questions: z.array(z.string().trim().min(1).max(MAX_QUESTION_LENGTH)).max(MAX_QUESTIONS),
  minutes: z.number().int().min(1).max(MAX_ITEM_MINUTES).nullable().default(null),
  /** Interview types that cover this item. Empty: every interview. */
  interviewTypeIds: z.array(z.uuid()).max(MAX_ITEM_TYPES).default([]),
});

export const kitInputSchema = z.object({
  /** NULL: the job's default kit. */
  stageId: z.uuid().nullable(),
  intro: z.string().trim().max(MAX_INTRO_LENGTH),
  items: z
    .array(kitItemInputSchema)
    .max(MAX_ITEMS)
    .refine((items) => new Set(items.map((item) => item.criterionKey)).size === items.length),
  /** The `updatedAt` the editor started from, or null for a new kit. */
  expectedUpdatedAt: z.string().nullable(),
});

export type KitInput = z.input<typeof kitInputSchema>;

/** As stored in `interview_kits.items`. `rubricId` pins the criteria version. */
export type KitItem = z.output<typeof kitItemInputSchema> & { rubricId: string };

export type Kit = {
  stageId: string | null;
  intro: string;
  items: KitItem[];
  updatedAt: string;
};

/** The items one interview covers. Without a known type, all of them. */
export function itemsForType<T extends { interviewTypeIds?: string[] }>(
  items: readonly T[],
  typeId: string | null,
): T[] {
  if (!typeId) return [...items];
  return items.filter((item) => !item.interviewTypeIds?.length || item.interviewTypeIds.includes(typeId));
}

export type CriterionCoverage = {
  key: string;
  label: string;
  /** Kits that cover it; `typeIds` empty means every interview type. */
  places: Array<{ stageId: string | null; typeIds: string[] }>;
};

/**
 * Where each criterion is asked. A criterion with no place is covered by no
 * interview; an item kept only for types that no longer exist covers nothing.
 */
export function coverage(
  criteria: ReadonlyArray<{ key: string; label: string }>,
  kits: ReadonlyArray<Pick<Kit, "stageId" | "items">>,
  typeIds: ReadonlySet<string>,
): CriterionCoverage[] {
  return criteria.map(({ key, label }) => ({
    key,
    label,
    places: kits.flatMap((kit) => {
      const item = kit.items.find((candidate) => candidate.criterionKey === key);
      if (!item) return [];
      const wanted = item.interviewTypeIds ?? [];
      const live = wanted.filter((id) => typeIds.has(id));
      return wanted.length && !live.length ? [] : [{ stageId: kit.stageId, typeIds: live }];
    }),
  }));
}
