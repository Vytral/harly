import "server-only";

import { and, asc, desc, eq, exists, inArray, isNull, sql, type SQL } from "drizzle-orm";

import {
  aiEvaluations,
  applicationStageHistory,
  applications,
  candidates,
  db,
  effectiveStageKindSql,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationReviews,
  evaluationRubrics,
  jobStages,
  jobs,
  scorecards,
} from "@harly/db";

import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { REVIEWABLE_RUBRIC_STATUSES } from "@/features/evaluations/score-facts";
import { realStageMoveSql } from "@/features/pipeline/history-sql";
import { scorecardVisibilitySql } from "@/features/scorecards/visibility";
import { jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { MATERIAL_CHANGED } from "@/lib/evaluation/score-facts";

import { MIN_GROUP, suppressPartition, suppressedShare } from "./suppress";

/**
 * How automatic evaluations behave, per job and criteria version. Aggregates
 * only: no name, no application, no date range and no export, so two views can
 * not be subtracted into a group smaller than the threshold. What a person may
 * not see on screen (an evaluation or a scorecard held by blind feedback, a
 * private criterion) is left out before anything is counted. Demographics are
 * never read here.
 */

export const VERDICTS = ["met", "partial", "not_met", "insufficient_evidence", "not_applicable"] as const;
export const SCORE_BANDS = ["0-19", "20-39", "40-59", "60-79", "80-100", "none"] as const;
export const REVIEW_KINDS = ["confirmed", "raised", "lowered", "other"] as const;
export const RECOMMENDATIONS = ["strong_yes", "yes", "maybe", "no", "needs_information"] as const;

/** `null` in any number of the report means "too few people to show". */
export type VersionSummary = {
  /** Null for evaluations made without a published version. */
  rubricId: string | null;
  version: number | null;
  publishedAt: string | null;
  /** Null when fewer than the minimum were evaluated; then nothing else is set. */
  evaluated: number | null;
  noScoreShare: number | null;
  averageCoverage: number | null;
  insufficientShare: number | null;
  agreementShare: number | null;
  overrideShare: number | null;
  rulesShare: number | null;
  /** Share of the runs asked of a model that the fixed rules scored instead. */
  fallbackShare: number | null;
};

export type CriterionMonitoring = {
  key: string;
  label: string;
  /** In the order of `VERDICTS`. */
  verdicts: (number | null)[];
  /** In the order of `REVIEW_KINDS`. */
  reviews: (number | null)[];
  agreementShare: number | null;
};

export type EvaluationMonitoring = {
  minimumGroupSize: number;
  jobs: { id: string; title: string }[];
  jobId: string | null;
  versions: VersionSummary[];
  selected: {
    rubricId: string | null;
    version: number | null;
    /** Null when fewer than the minimum were evaluated. */
    detail: {
      /** In the order of `SCORE_BANDS`. */
      scores: (number | null)[];
      criteria: CriterionMonitoring[];
      recommendations: { value: string; people: number | null; advancedShare: number | null }[];
    } | null;
  } | null;
  /** Evaluations left out because the viewer still owes feedback on them. */
  heldBack: number;
};

const rows = async <T>(query: SQL) => (await db.execute(query)) as unknown as T[];

/** Jobs of the viewer's scope that have at least one evaluation. */
async function evaluatedJobs(viewer: WorkspaceSearchActor) {
  return db
    .select({ id: jobs.id, title: jobs.title })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, viewer.workspaceId),
        isNull(jobs.deletedAt),
        jobScopeSql(viewer),
        exists(
          db
            .select({ one: sql`1` })
            .from(aiEvaluations)
            .where(and(eq(aiEvaluations.jobId, jobs.id), eq(aiEvaluations.workspaceId, viewer.workspaceId))),
        ),
      ),
    )
    .orderBy(asc(jobs.title), asc(jobs.id));
}

export async function loadEvaluationMonitoring(
  viewer: WorkspaceSearchActor,
  selection: { jobId?: string | null; rubricId?: string | null } = {},
): Promise<EvaluationMonitoring> {
  const jobList = await evaluatedJobs(viewer);
  // Only a job of the list is ever queried: that is the scope check.
  const jobId = jobList.find((job) => job.id === selection.jobId)?.id ?? jobList[0]?.id ?? null;
  const empty = { minimumGroupSize: MIN_GROUP, jobs: jobList, jobId, versions: [], selected: null, heldBack: 0 };
  if (!jobId) return empty;

  const workspaceId = viewer.workspaceId;
  const hidden = [...(await hiddenScoreApplicationIds(viewer))];
  // One parameter however many there are.
  const notHidden = hidden.length
    ? sql`and ${aiEvaluations.applicationId} <> all(string_to_array(${hidden.join(",")}, ',')::uuid[])`
    : sql``;
  const reviewable = sql.join(REVIEWABLE_RUBRIC_STATUSES.map((status) => sql`${status}`), sql`, `);

  /** Current evaluations of the job's active people, with their published version. */
  const current = sql`current_evaluations as materialized (
    select ${aiEvaluations.id} as id, ${aiEvaluations.applicationId} as application_id,
      ${aiEvaluations.candidateId} as person, ${evaluationRubrics.id} as rubric_id,
      ${aiEvaluations.score} as score, ${aiEvaluations.evidenceCoverage} as coverage,
      ${aiEvaluations.recommendation} as recommendation, ${aiEvaluations.source} as source,
      coalesce(${aiEvaluations.evaluationMetadataSnapshot}->>'aiFellBack', '') = 'true' as fell_back
    from ${aiEvaluations}
    inner join ${candidates} on ${candidates.id} = ${aiEvaluations.candidateId} and ${candidates.deletedAt} is null
    left join ${evaluationRubrics} on ${evaluationRubrics.id} = ${aiEvaluations.rubricId}
      and ${evaluationRubrics.status} in (${reviewable})
    where ${aiEvaluations.workspaceId} = ${workspaceId} and ${aiEvaluations.jobId} = ${jobId}
      and ${aiEvaluations.evaluationStatus} <> ${MATERIAL_CHANGED} ${notHidden}
  )`;

  const [overall, published, heldBack] = await Promise.all([
    rows<{
      rubric_id: string | null; people: number; no_score: number; coverage: number | null;
      rules: number; fallbacks: number; asked: number;
      b0: number; b1: number; b2: number; b3: number; b4: number;
    }>(sql`
      with ${current}
      select rubric_id, count(distinct person)::int as people,
        count(distinct person) filter (where score is null)::int as no_score,
        round(avg(coverage))::int as coverage,
        count(distinct person) filter (where source = 'rules')::int as rules,
        count(distinct person) filter (where fell_back)::int as fallbacks,
        count(distinct person) filter (where fell_back or source = 'ai')::int as asked,
        count(distinct person) filter (where score < 20)::int as b0,
        count(distinct person) filter (where score between 20 and 39)::int as b1,
        count(distinct person) filter (where score between 40 and 59)::int as b2,
        count(distinct person) filter (where score between 60 and 79)::int as b3,
        count(distinct person) filter (where score >= 80)::int as b4
      from current_evaluations group by rubric_id
    `),
    db
      .select({ id: evaluationRubrics.id, version: evaluationRubrics.version, publishedAt: evaluationRubrics.publishedAt })
      .from(evaluationRubrics)
      .where(
        and(
          eq(evaluationRubrics.workspaceId, workspaceId),
          eq(evaluationRubrics.jobId, jobId),
          inArray(evaluationRubrics.status, REVIEWABLE_RUBRIC_STATUSES),
        ),
      )
      .orderBy(desc(evaluationRubrics.version)),
    hidden.length
      ? db.$count(
          aiEvaluations,
          and(
            eq(aiEvaluations.workspaceId, workspaceId),
            eq(aiEvaluations.jobId, jobId),
            inArray(aiEvaluations.applicationId, hidden),
          ),
        )
      : 0,
  ]);
  if (overall.length === 0) return { ...empty, heldBack };

  const seesPrivate = viewer.permissions.includes("jobs:view");
  /** Joins a row to its criterion, leaving out what the viewer may not read. */
  const shown = (key: SQL) => sql`inner join ${evaluationCriteria} on ${evaluationCriteria.rubricId} = e.rubric_id
    and ${evaluationCriteria.key} = ${key}
    ${seesPrivate ? sql`` : sql`and ${evaluationCriteria.isPrivate} is not true`}`;

  const [verdicts, insufficient, reviews, overrides, panel] = await Promise.all([
    rows<{ rubric_id: string; key: string; status: string; people: number }>(sql`
      with ${current}
      select e.rubric_id, r.criterion_key as key, r.status, count(distinct e.person)::int as people
      from current_evaluations e
      inner join ${evaluationCriterionResults} as r on r.evaluation_id = e.id
      ${shown(sql`r.criterion_key`)}
      group by 1, 2, 3
    `),
    rows<Share>(sql`
      with ${current}
      select e.rubric_id, r.criterion_key as key,
        ${shareColumns(sql`r.status = 'insufficient_evidence'`)}
      from current_evaluations e
      inner join ${evaluationCriterionResults} as r on r.evaluation_id = e.id
      ${shown(sql`r.criterion_key`)}
      group by grouping sets ((e.rubric_id, r.criterion_key), (e.rubric_id))
    `),
    rows<{ rubric_id: string; key: string; kind: string; people: number }>(sql`
      with ${current}, ${latestReviews(workspaceId)}
      select e.rubric_id, e.criterion_key as key, e.kind, count(distinct e.person)::int as people
      from latest_reviews e ${shown(sql`e.criterion_key`)}
      group by 1, 2, 3
    `),
    rows<Share>(sql`
      with ${current}, ${latestReviews(workspaceId)}
      select e.rubric_id, e.criterion_key as key, ${shareColumns(sql`e.kind <> 'confirmed'`)}
      from latest_reviews e ${shown(sql`e.criterion_key`)}
      group by grouping sets ((e.rubric_id, e.criterion_key), (e.rubric_id))
    `),
    panelAgreement(viewer, current, shown),
  ]);

  const byRubric = new Map(overall.map((row) => [row.rubric_id, row]));
  const listed = [
    ...published.filter((rubric) => byRubric.has(rubric.id)),
    ...(byRubric.has(null) ? [{ id: null, version: null, publishedAt: null }] : []),
  ];

  const criteria = published.length
    ? await db
        .select({ rubricId: evaluationCriteria.rubricId, key: evaluationCriteria.key, label: evaluationCriteria.label })
        .from(evaluationCriteria)
        .where(
          and(
            inArray(evaluationCriteria.rubricId, published.map((rubric) => rubric.id)),
            seesPrivate ? undefined : sql`${evaluationCriteria.isPrivate} is not true`,
          ),
        )
        .orderBy(asc(evaluationCriteria.position), asc(evaluationCriteria.key))
    : [];

  /**
   * A figure over all criteria of a version. It is withheld when exactly one of
   * its criteria is, which could otherwise be worked out from the others.
   */
  const total = (list: Share[], rubricId: string | null) => {
    const mine = list.filter((row) => row.rubric_id === rubricId);
    const all = mine.find((row) => row.key === null);
    const withheld = mine.filter((row) => row.key !== null && shareOf(row) === null);
    return all && withheld.length !== 1 ? shareOf(all) : null;
  };

  const versions: VersionSummary[] = listed.map((rubric) => {
    const row = byRubric.get(rubric.id)!;
    const identity = { rubricId: rubric.id, version: rubric.version, publishedAt: rubric.publishedAt?.toISOString() ?? null };
    if (row.people < MIN_GROUP) {
      return { ...identity, evaluated: null, noScoreShare: null, averageCoverage: null, insufficientShare: null, agreementShare: null, overrideShare: null, rulesShare: null, fallbackShare: null };
    }
    const scores = scoreCells(row);
    return {
      ...identity,
      evaluated: row.people,
      noScoreShare: scores[5] === null ? null : suppressedShare(row.no_score, row.people - row.no_score),
      averageCoverage: row.coverage,
      insufficientShare: total(insufficient, rubric.id),
      agreementShare: total(panel, rubric.id),
      overrideShare: total(overrides, rubric.id),
      rulesShare: suppressedShare(row.rules, row.people - row.rules),
      fallbackShare: suppressedShare(row.fallbacks, row.asked - row.fallbacks),
    };
  });

  const chosen =
    versions.find((version) => (version.rubricId ?? "none") === selection.rubricId) ??
    versions.find((version) => version.evaluated !== null) ??
    versions[0]!;
  const row = byRubric.get(chosen.rubricId)!;
  const selected: EvaluationMonitoring["selected"] = {
    rubricId: chosen.rubricId,
    version: chosen.version,
    detail: null,
  };
  if (row.people >= MIN_GROUP) {
    const cellsOf = <T extends { rubric_id: string; key: string; people: number }>(
      list: T[],
      key: string,
      values: readonly string[],
      of: (entry: T) => string,
    ) =>
      suppressPartition(
        values.map(
          (value) =>
            list.find((entry) => entry.rubric_id === chosen.rubricId && entry.key === key && of(entry) === value)
              ?.people ?? 0,
        ),
      );
    selected.detail = {
      scores: scoreCells(row),
      criteria: criteria
        .filter((criterion) => criterion.rubricId === chosen.rubricId)
        .map((criterion) => {
          const agreement = panel.find((entry) => entry.rubric_id === chosen.rubricId && entry.key === criterion.key);
          return {
            key: criterion.key,
            label: criterion.label,
            verdicts: cellsOf(verdicts, criterion.key, VERDICTS, (entry) => entry.status),
            reviews: cellsOf(reviews, criterion.key, REVIEW_KINDS, (entry) => entry.kind),
            agreementShare: agreement ? shareOf(agreement) : null,
          };
        }),
      recommendations: await passRates(viewer, jobId, current, chosen.rubricId),
    };
  }

  return { ...empty, versions, selected, heldBack };
}

/** Two sides of a share and the people on each; `key` is null for a whole version. */
type Share = { rubric_id: string; key: string | null; yes: number; no: number; yes_people: number; no_people: number };

const shareColumns = (yes: SQL) => sql`count(*) filter (where ${yes})::int as yes,
  count(*) filter (where not (${yes}))::int as no,
  count(distinct e.person) filter (where ${yes})::int as yes_people,
  count(distinct e.person) filter (where not (${yes}))::int as no_people`;

const shareOf = (row: Share) => suppressedShare(row.yes, row.no, { yes: row.yes_people, no: row.no_people });

/** The last word on each criterion of each current evaluation, and which way it went. */
const latestReviews = (workspaceId: string) => sql`latest_reviews as (
  select rubric_id, person, criterion_key,
    case when action = 'confirm' then 'confirmed'
      when array_position(array['not_met', 'insufficient_evidence', 'partial', 'met'], to_status)
        > array_position(array['not_met', 'insufficient_evidence', 'partial', 'met'], from_status) then 'raised'
      when array_position(array['not_met', 'insufficient_evidence', 'partial', 'met'], to_status)
        < array_position(array['not_met', 'insufficient_evidence', 'partial', 'met'], from_status) then 'lowered'
      else 'other' end as kind
  from (
    select distinct on (c.application_id, v.criterion_key)
      c.rubric_id, c.person, v.criterion_key, v.action, v.from_status, v.to_status
    from current_evaluations c
    inner join ${evaluationReviews} as v on v.application_id = c.application_id and v.rubric_id = c.rubric_id
    where v.workspace_id = ${workspaceId}
    order by c.application_id, v.criterion_key, v.created_at desc, v.id desc
  ) last_word
)`;

function scoreCells(row: { b0: number; b1: number; b2: number; b3: number; b4: number; no_score: number }) {
  return suppressPartition([row.b0, row.b1, row.b2, row.b3, row.b4, row.no_score]);
}

/**
 * Where the automatic verdict and the interviewers' ratings of the same
 * criterion can be compared: met or not met, against an average of the ratings
 * above or below the middle of the four-point scale.
 */
async function panelAgreement(viewer: WorkspaceSearchActor, current: SQL, shown: (key: SQL) => SQL) {
  const visibility = await scorecardVisibilitySql(viewer);
  return rows<Share>(sql`
    with ${current},
    rated as (
      select ${scorecards.applicationId} as application_id, ${scorecards.rubricId} as rubric_id,
        entry->>'key' as key, avg((entry->>'rating')::numeric) as rating
      from ${scorecards}
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(${scorecards.criteria}) = 'array' then ${scorecards.criteria} else '[]'::jsonb end
      ) as entry
      where ${scorecards.workspaceId} = ${viewer.workspaceId}
        and ${scorecards.rubricId} in (select rubric_id from current_evaluations)
        and jsonb_typeof(entry->'rating') = 'number' and entry->>'key' is not null
        ${visibility ? sql`and ${visibility}` : sql``}
      group by 1, 2, 3
    ),
    compared as (
      select e.rubric_id, e.person, r.criterion_key as key, (r.status = 'met') = (p.rating > 2.5) as agrees
      from current_evaluations e
      inner join rated p on p.application_id = e.application_id and p.rubric_id = e.rubric_id
      inner join ${evaluationCriterionResults} as r on r.evaluation_id = e.id and r.criterion_key = p.key
      ${shown(sql`r.criterion_key`)}
      where r.status in ('met', 'not_met') and p.rating <> 2.5
    )
    select e.rubric_id, e.key, ${shareColumns(sql`e.agrees`)}
    from compared e
    group by grouping sets ((e.rubric_id, e.key), (e.rubric_id))
  `);
}

/** Of the people with each recommendation, how many reached an interview or later. */
async function passRates(viewer: WorkspaceSearchActor, jobId: string, current: SQL, rubricId: string | null) {
  const passed = sql`('interview', 'offer', 'hired')`;
  const found = await rows<{ recommendation: string; people: number; advanced: number }>(sql`
    with ${current},
    cohort as (
      select application_id, person, recommendation from current_evaluations
      where rubric_id ${rubricId ? sql`= ${rubricId}` : sql`is null`}
    ),
    reached as (
      select h.application_id
      from ${applicationStageHistory} as h
      inner join ${jobStages} on ${jobStages.id} = h.to_stage_id
      where ${jobStages.jobId} = ${jobId} and ${effectiveStageKindSql(jobStages)} in ${passed}
        and ${realStageMoveSql("h")}
      union
      select ${applications.id} from ${applications}
      inner join ${jobStages} on ${jobStages.id} = ${applications.currentStageId}
      where ${applications.workspaceId} = ${viewer.workspaceId} and ${applications.jobId} = ${jobId}
        and ${effectiveStageKindSql(jobStages)} in ${passed}
    )
    select c.recommendation, count(distinct c.person)::int as people,
      count(distinct c.person) filter (where reached.application_id is not null)::int as advanced
    from cohort c
    left join reached on reached.application_id = c.application_id
    group by 1
  `);
  const people = RECOMMENDATIONS.map((value) => found.find((row) => row.recommendation === value)?.people ?? 0);
  const cells = suppressPartition(people);
  return RECOMMENDATIONS.map((value, index) => {
    const advanced = found.find((row) => row.recommendation === value)?.advanced ?? 0;
    return {
      value,
      people: cells[index]!,
      advancedShare: cells[index] === null ? null : suppressedShare(advanced, people[index]! - advanced),
    };
  });
}
