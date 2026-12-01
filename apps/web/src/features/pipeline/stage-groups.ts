import { phaseKind, type PhaseStage } from "@/features/applications/next-steps";
import type { StatusTone } from "@/lib/status-tone";

/**
 * Where an application stands in the hiring funnel, in five buckets, for the
 * stat tiles over a job's applications (Deel-style "Under review · Offer ·
 * Hired"). Decided from the stored stage kind and the application status,
 * never a stage name; a custom stage counts with the stage before it.
 */
export const STAGE_GROUPS = ["review", "interview", "offer", "hired", "closed"] as const;
export type StageGroup = (typeof STAGE_GROUPS)[number];

/** One status tone per group (lib/status-tone: info = in progress, success = hired). */
export const STAGE_GROUP_TONE: Record<StageGroup, StatusTone> = {
  review: "neutral",
  interview: "info",
  offer: "info",
  hired: "success",
  closed: "danger",
};

export function stageGroupOf(input: {
  status: "active" | "hired" | "rejected" | "withdrawn";
  stages: readonly PhaseStage[];
  currentStageId: string | null;
}): StageGroup {
  if (input.status === "hired") return "hired";
  if (input.status !== "active") return "closed";
  switch (phaseKind({ stages: input.stages, currentStageId: input.currentStageId })) {
    case "interview":
      return "interview";
    case "offer":
      return "offer";
    case "hired":
      return "hired";
    case "rejected":
    case "withdrawn":
      return "closed";
    default:
      return "review";
  }
}

/** How many applications sit in each group. */
export function countStageGroups(groups: readonly StageGroup[]): Record<StageGroup, number> {
  const counts = Object.fromEntries(STAGE_GROUPS.map((group) => [group, 0])) as Record<
    StageGroup,
    number
  >;
  for (const group of groups) counts[group] += 1;
  return counts;
}
