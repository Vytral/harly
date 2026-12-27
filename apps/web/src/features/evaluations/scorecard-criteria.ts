import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";

import { db, evaluationRubrics } from "@harly/db";

import { loadRubricCriteria, type Criterion } from "./published-criteria";
import {
  visibleScorecardEntries,
  type ScorecardEntry,
} from "./scorecard-entries";

/**
 * The criteria an interviewer fills a scorecard on. No session and no
 * permission check: callers have resolved the workspace and the job, and say
 * whether the person may read private criteria (jobs:view). Someone who may not
 * gets neither a private label nor any guidance.
 */

export type ScorecardCriterion = {
  key: string;
  label: string;
  guidance: string | null;
  anchors: Record<string, string> | null;
};

export type ScorecardCriteria = {
  rubricId: string;
  version: number;
  items: ScorecardCriterion[];
  /** Private criteria were left out of `items`. */
  withheld: boolean;
};

/** The published version, or one that was published before. */
async function findRubric(
  input: { workspaceId: string; jobId: string; rubricId?: string | null },
  database: Pick<typeof db, "select">,
) {
  const [rubric] = await database
    .select({ id: evaluationRubrics.id, version: evaluationRubrics.version })
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.workspaceId, input.workspaceId),
        eq(evaluationRubrics.jobId, input.jobId),
        input.rubricId
          ? and(
              eq(evaluationRubrics.id, input.rubricId),
              inArray(evaluationRubrics.status, ["published", "archived"]),
            )
          : eq(evaluationRubrics.status, "published"),
      ),
    )
    .orderBy(desc(evaluationRubrics.version))
    .limit(1);
  return rubric ?? null;
}

/** Disqualifiers and resume-only criteria are not rated in an interview. */
export function assessedInInterview(criterion: Criterion): boolean {
  return !criterion.excluded && criterion.assessedIn !== "application";
}

export async function loadScorecardCriteria(input: {
  workspaceId: string;
  jobId: string;
  /** The version a saved scorecard was filled against. */
  rubricId?: string | null;
  seesPrivate: boolean;
}): Promise<ScorecardCriteria | null> {
  const rubric = await findRubric(input, db);
  if (!rubric) return null;
  const all = (await loadRubricCriteria([rubric.id])).get(rubric.id)!.filter(assessedInInterview);
  const shown = input.seesPrivate ? all : all.filter((criterion) => !criterion.isPrivate);
  if (all.length === 0) return null;
  return {
    rubricId: rubric.id,
    version: rubric.version,
    withheld: shown.length < all.length,
    items: shown.map((criterion) => ({
      key: criterion.key,
      label: criterion.label,
      guidance: input.seesPrivate ? (criterion.description ?? null) : null,
      // The anchors say what good evidence looks like: guidance, too.
      anchors: input.seesPrivate ? (criterion.anchors ?? null) : null,
    })),
  };
}

export class UnknownCriterionError extends Error {
  constructor() {
    super("That criterion is not part of the version this scorecard uses.");
  }
}

/**
 * What to store for a submitted `criteria` list. Keyed entries take the label
 * and privacy of the pinned version, never the caller's. Without a key, or when
 * the job has no such criterion and the caller named no version, an entry is
 * kept as a free one.
 */
export async function resolveScorecardEntries(
  database: Pick<typeof db, "select">,
  input: {
    workspaceId: string;
    jobId: string;
    entries: ScorecardEntry[];
    rubricId?: string | null;
    previous?: { rubricId: string | null; criteria: unknown } | null;
    seesPrivate: boolean;
  },
): Promise<{ criteria: ScorecardEntry[]; rubricId: string | null }> {
  const wanted = input.rubricId ?? input.previous?.rubricId ?? null;
  const needsRubric = Boolean(input.rubricId) || input.entries.some((entry) => entry.key);
  const rubric = needsRubric ? await findRubric({ ...input, rubricId: wanted }, database) : null;
  if (input.rubricId && !rubric) throw new UnknownCriterionError();
  const known = new Map(
    rubric
      ? (await loadRubricCriteria([rubric.id], database))
          .get(rubric.id)!
          .filter((criterion) => assessedInInterview(criterion) && (input.seesPrivate || !criterion.isPrivate))
          .map((criterion) => [criterion.key, criterion])
      : [],
  );

  let pinned = false;
  const criteria = input.entries.map(({ key, label, rating, note, score }) => {
    const criterion = key ? known.get(key) : undefined;
    if (key && !criterion && input.rubricId) throw new UnknownCriterionError();
    pinned ||= Boolean(criterion);
    return {
      ...(criterion ? { key, label: criterion.label } : { label }),
      ...(rating === undefined ? {} : { rating }),
      ...(note?.trim() ? { note: note.trim() } : {}),
      ...(criterion?.isPrivate ? { private: true } : {}),
      ...(score === undefined ? {} : { score }),
    };
  });

  // An author who lost access to private criteria keeps what they wrote on them.
  const kept =
    !input.seesPrivate && rubric && rubric.id === input.previous?.rubricId
      ? (input.previous.criteria as ScorecardEntry[]).filter(
          (entry) => visibleScorecardEntries([entry], false).length === 0,
        )
      : [];
  return { criteria: [...criteria, ...kept], rubricId: pinned || kept.length ? rubric!.id : null };
}
