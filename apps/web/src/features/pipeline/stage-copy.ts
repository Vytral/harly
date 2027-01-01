import type { JobStage, jobStages } from "@harly/db";

/**
 * What copying a stage to another job carries over. Every `job_stages` column
 * is either copied or listed in `STAGE_COLUMNS_NOT_COPIED` with its reason;
 * `stage-copy.test.ts` compares both lists with the schema, so a new column
 * cannot be silently dropped. Any code that copies stages (job duplication,
 * templates) must go through `copiedStageValues`. Copies stay in one workspace:
 * team notices and interview types name its members and records.
 */
export const STAGE_COPIED_COLUMNS = [
  "name",
  "publicName",
  "color",
  "order",
  "kind",
  "slaDays",
  "emailConfig",
  "emailMode",
  "teamNotice",
  "candidateNextStep",
  "candidateResponseDays",
  "interviewTemplateId",
] as const satisfies readonly (keyof JobStage)[];

export const STAGE_COLUMNS_NOT_COPIED = {
  id: "The copy is a new row.",
  workspaceId: "Taken from the target job.",
  jobId: "Taken from the target job.",
  archivedAt: "Only active stages are copied, so the copy is never archived.",
  createdAt: "Dates of the new row.",
  updatedAt: "Dates of the new row.",
} as const satisfies Partial<Record<keyof JobStage, string>>;

/** Insert values for a copy of an active stage. The JSON settings are copied whole. */
export function copiedStageValues(
  source: Pick<JobStage, (typeof STAGE_COPIED_COLUMNS)[number]>,
  target: { workspaceId: string; jobId: string },
): typeof jobStages.$inferInsert {
  const copied = Object.fromEntries(
    STAGE_COPIED_COLUMNS.map((column) => [column, source[column]]),
  ) as Pick<JobStage, (typeof STAGE_COPIED_COLUMNS)[number]>;
  return { ...copied, ...target };
}
