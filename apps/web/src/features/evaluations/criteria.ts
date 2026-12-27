import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, max, ne, sql } from "drizzle-orm";

import {
  aiEvaluations,
  applications,
  db,
  evaluationCriteria,
  evaluationRubrics,
  jobs,
  user,
  type Job,
} from "@harly/db";

import { legacyAwareSections } from "@/features/jobs/form-values";
import { normalizeJobApplicationConfig, parseKeywords } from "@/features/jobs/config";
import {
  actorCanAccess,
  actorHoldsPermission,
  type ActorAccess,
} from "@/features/workspaces/actor-access";
import { requireJobPermission } from "@/features/workspaces/permissions-server";
import { suggestCriteriaWithAI } from "@/lib/ai/surfaces/suggest-criteria";
import { isAiLimitError } from "@/lib/ai/limit-error";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { logAuditEvent } from "@/lib/audit-log";
import { buildStructuredCriteria, toDraftCriteria } from "@/lib/evaluation/criteria-builder";
import { diffCriteria, type CriteriaDiff } from "@/lib/evaluation/criteria-diff";
import { lintCriteria, type CriterionWordingWarning } from "@/lib/evaluation/criteria-lint";
import { extractRequirementCandidates, toSuggestedCriterion } from "@/lib/evaluation/job-intent";
import type { RulesInput } from "@/lib/evaluation/rules";
import { stableJson } from "@/lib/evaluation/snapshot";
import { createLogger } from "@/lib/logger";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";
import { enforceRateLimit } from "@/server/api/ratelimit";
import { emitWebhookEvent } from "@/server/webhooks/emit";

import { loadRubricCriteria, type Criterion } from "./published-criteria";
import {
  criteriaListSchema,
  findInvalidGate,
  MAX_CRITERIA,
  toEffectiveCriteria,
  type EffectiveRubricCriterion,
  type EvaluationCriterionInput,
} from "./rubric-schema";

export { getPublicCriteria } from "./published-criteria";
export type { Criterion, PublicCriterion } from "./published-criteria";

/**
 * The scoring-criteria lifecycle: one mutable draft per job, immutable
 * published versions. Every exported function checks permission and job scope
 * itself: against the session by default, or against `access` for callers
 * without one (REST API keys).
 */

const log = createLogger("criteria");

export type CriteriaErrorCode =
  | "not_found"
  | "forbidden"
  | "conflict"
  | "no_draft"
  | "invalid"
  | "knockout_needs_required"
  | "unknown_question";

export class CriteriaError extends Error {
  constructor(
    readonly code: CriteriaErrorCode,
    readonly details: { key?: string; issues?: string[]; updatedAt?: string | null; updatedBy?: string | null } = {},
  ) {
    super(`criteria: ${code}`);
    this.name = "CriteriaError";
  }
}

type Person = { id: string; name: string } | null;

export type CriteriaDraft = {
  rubricId: string;
  /** Concurrency token: send it back as `expectedUpdatedAt`. */
  updatedAt: string;
  updatedBy: Person;
  basedOnVersion: number | null;
  publishCriteria: boolean;
  criteria: Criterion[];
  warnings: CriterionWordingWarning[];
};

export type CriteriaVersionSummary = {
  rubricId: string;
  version: number;
  /** `published` is the one scoring uses; `archived` was published before. */
  status: "published" | "archived";
  publishedAt: string | null;
  publishedBy: Person;
  note: string | null;
  publishCriteria: boolean;
  basedOnVersion: number | null;
  criteriaCount: number;
};

export type CriteriaVersion = CriteriaVersionSummary & { criteria: Criterion[] };

export type CriteriaState = {
  published: CriteriaVersion | null;
  draft: CriteriaDraft | null;
  /** Newest first. */
  versions: CriteriaVersionSummary[];
  /** What the job is scored on while nothing is published. */
  implicit: Criterion[];
  /** The application questions a criterion can link to. */
  questions: Array<{ key: string; label: string }>;
};

type Caller = { workspaceId: string; userId: string; email?: string; job: Job };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = Pick<typeof db, "select">;
type RubricRow = typeof evaluationRubrics.$inferSelect;

async function authorize(
  permission: "jobs:view" | "jobs:edit",
  jobId: string,
  access?: ActorAccess,
): Promise<Caller> {
  let caller: Omit<Caller, "job">;
  if (access) {
    if (!actorHoldsPermission(access, permission)) throw new CriteriaError("forbidden");
    if (!(await actorCanAccess(access, "job", jobId))) throw new CriteriaError("not_found");
    caller = { workspaceId: access.workspaceId, userId: access.userId };
  } else {
    const context = await requireJobPermission(permission, jobId);
    caller = { workspaceId: context.organization.id, userId: context.user.id, email: context.user.email };
  }
  const [job] = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, caller.workspaceId), isNull(jobs.deletedAt)))
    .limit(1);
  if (!job) throw new CriteriaError("not_found");
  return { ...caller, job };
}

/** Serialises every write of one job's criteria. */
async function lockCriteria(tx: Tx, workspaceId: string, jobId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`criteria:${workspaceId}:${jobId}`}, 0))`,
  );
}

function scopedTo(workspaceId: string, jobId: string) {
  return and(eq(evaluationRubrics.workspaceId, workspaceId), eq(evaluationRubrics.jobId, jobId));
}

/** Identity of a set of criteria: equal content is the same version. */
function contentHash(criteria: EffectiveRubricCriterion[]): string {
  const content = criteria.map((item) => ({
    ...item,
    sourceProvenance: item.sourceProvenance ?? null,
    position: undefined,
  }));
  return createHash("sha256").update(stableJson(content)).digest("hex");
}

async function findDraft(database: Reader, workspaceId: string, jobId: string) {
  const [row] = await database
    .select()
    .from(evaluationRubrics)
    .where(and(scopedTo(workspaceId, jobId), eq(evaluationRubrics.status, "draft")))
    .orderBy(desc(evaluationRubrics.updatedAt))
    .limit(1);
  return row ?? null;
}

/** Published and formerly published versions, newest first. */
async function findVersions(database: Reader, workspaceId: string, jobId: string) {
  return database
    .select()
    .from(evaluationRubrics)
    .where(and(scopedTo(workspaceId, jobId), inArray(evaluationRubrics.status, ["published", "archived"])))
    .orderBy(desc(evaluationRubrics.version));
}

async function peopleFor(ids: Array<string | null>): Promise<Map<string, Person>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, wanted));
  return new Map(rows.map((row) => [row.id, row]));
}

async function toDraft(row: RubricRow, versions: RubricRow[]): Promise<CriteriaDraft> {
  const criteria = (await loadRubricCriteria([row.id])).get(row.id)!;
  const people = await peopleFor([row.createdById]);
  return {
    rubricId: row.id,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: people.get(row.createdById ?? "") ?? null,
    basedOnVersion: versions.find((item) => item.id === row.basedOnId)?.version ?? null,
    publishCriteria: row.publishCriteria ?? false,
    criteria,
    warnings: lintCriteria(criteria),
  };
}

async function toVersions(rows: RubricRow[]): Promise<CriteriaVersion[]> {
  const criteria = await loadRubricCriteria(rows.map((row) => row.id));
  const people = await peopleFor(rows.map((row) => row.publishedById));
  return rows.map((row) => ({
    rubricId: row.id,
    version: row.version,
    status: row.status as "published" | "archived",
    publishedAt: row.publishedAt?.toISOString() ?? null,
    publishedBy: people.get(row.publishedById ?? "") ?? null,
    note: row.note,
    publishCriteria: row.publishCriteria ?? false,
    basedOnVersion: rows.find((item) => item.id === row.basedOnId)?.version ?? null,
    criteriaCount: criteria.get(row.id)!.length,
    criteria: criteria.get(row.id)!,
  }));
}

function implicitCriteria(job: Job): Criterion[] {
  const structured = buildStructuredCriteria({
    job: {
      title: job.title,
      description: job.description,
      requirements: job.requirements,
      sector: job.sector,
      experienceLevel: job.experienceLevel,
      education: job.education,
      keywords: parseKeywords(job.keywords),
    },
  } as RulesInput);
  return toEffectiveCriteria(toDraftCriteria(structured).slice(0, MAX_CRITERIA)).map((item, position) => ({
    ...item,
    position,
  }));
}

function jobQuestions(job: Job) {
  return normalizeJobApplicationConfig(job.applicationConfig).questions.map((question) => ({
    key: question.id,
    label: question.label,
  }));
}

export async function getCriteria(jobId: string, access?: ActorAccess): Promise<CriteriaState> {
  const { workspaceId, job } = await authorize("jobs:view", jobId, access);
  const rows = await findVersions(db, workspaceId, jobId);
  const draftRow = await findDraft(db, workspaceId, jobId);
  const versions = await toVersions(rows);
  return {
    published: versions.find((item) => item.status === "published") ?? null,
    draft: draftRow ? await toDraft(draftRow, rows) : null,
    versions: versions.map((item) => ({ ...item, criteria: undefined })),
    implicit: implicitCriteria(job),
    questions: jobQuestions(job),
  };
}

export async function getCriteriaVersion(
  jobId: string,
  rubricId: string,
  access?: ActorAccess,
): Promise<CriteriaVersion> {
  const { workspaceId } = await authorize("jobs:view", jobId, access);
  const version = (await toVersions(await findVersions(db, workspaceId, jobId))).find(
    (item) => item.rubricId === rubricId,
  );
  if (!version) throw new CriteriaError("not_found");
  return version;
}

/**
 * The difference between two states of a job's criteria. Defaults: from the
 * published version (or the implicit criteria) to the draft.
 */
export async function getCriteriaDiff(
  jobId: string,
  options: { fromRubricId?: string; toRubricId?: string } = {},
  access?: ActorAccess,
): Promise<CriteriaDiff<Omit<Criterion, "position">> & { fromVersion: number | null; toVersion: number | null }> {
  const state = await getCriteria(jobId, access);
  const version = async (rubricId: string) => getCriteriaVersion(jobId, rubricId, access);
  const from = options.fromRubricId ? await version(options.fromRubricId) : state.published;
  const to = options.toRubricId ? await version(options.toRubricId) : null;
  if (!to && !state.draft) throw new CriteriaError("no_draft");
  return {
    ...diffCriteria<Omit<Criterion, "position">>(
      from?.criteria ?? state.implicit,
      to?.criteria ?? state.draft!.criteria,
    ),
    fromVersion: from?.version ?? null,
    toVersion: to?.version ?? null,
  };
}

function parseCriteria(input: unknown): EffectiveRubricCriterion[] {
  const parsed = criteriaListSchema.safeParse(input);
  if (!parsed.success) {
    throw new CriteriaError("invalid", {
      issues: parsed.error.issues.map((issue) => `${issue.path.join(".") || "criteria"}: ${issue.message}`),
    });
  }
  const gate = findInvalidGate(parsed.data);
  if (gate) throw new CriteriaError("knockout_needs_required", { key: gate.key ?? gate.label });
  return toEffectiveCriteria(parsed.data);
}

async function nextVersion(tx: Tx, workspaceId: string, jobId: string, excludeId?: string) {
  const [latest] = await tx
    .select({ version: max(evaluationRubrics.version) })
    .from(evaluationRubrics)
    .where(and(scopedTo(workspaceId, jobId), excludeId ? ne(evaluationRubrics.id, excludeId) : undefined));
  return Number(latest?.version ?? 0) + 1;
}

async function writeCriteria(tx: Tx, rubricId: string, criteria: EffectiveRubricCriterion[]) {
  await tx.delete(evaluationCriteria).where(eq(evaluationCriteria.rubricId, rubricId));
  await tx.insert(evaluationCriteria).values(
    criteria.map((item, position) => ({
      rubricId,
      position,
      key: item.key,
      label: item.label,
      type: item.type,
      importance: item.importance,
      weight: item.weight,
      aliases: item.aliases,
      minimumValue: item.minimumValue,
      isKnockout: item.isKnockout,
      excluded: item.excluded,
      sourceProvenance: item.sourceProvenance ?? null,
      description: item.description,
      isPrivate: item.isPrivate,
      assessedIn: item.assessedIn,
      anchors: item.anchors,
      questionKey: item.questionKey,
    })),
  );
}

/** Never labels or guidance: the audit log is read more widely than a job. */
function audit(caller: Caller, action: string, metadata: Record<string, unknown>) {
  return logAuditEvent({
    workspaceId: caller.workspaceId,
    actorId: caller.userId,
    actorEmail: caller.email,
    action,
    resourceType: "job",
    resourceId: caller.job.id,
    severity: "info",
    metadata,
  });
}

/** Refuse a write made against a draft that has since changed or gone. */
async function assertCurrent(draft: RubricRow | null, expectedUpdatedAt: string | null) {
  const current = draft?.updatedAt.toISOString() ?? null;
  if (current === expectedUpdatedAt) return;
  const people = await peopleFor([draft?.createdById ?? null]);
  throw new CriteriaError("conflict", {
    updatedAt: current,
    updatedBy: people.get(draft?.createdById ?? "")?.name ?? null,
  });
}

type WriteDraftInput = {
  criteria: EffectiveRubricCriterion[];
  expectedUpdatedAt: string | null;
  expectedPublishedId?: string | null;
  publishCriteria?: boolean;
  basedOnId?: string;
};

async function writeDraft(caller: Caller, input: WriteDraftInput) {
  const { workspaceId, job } = caller;
  return db.transaction(async (tx) => {
    await lockCriteria(tx, workspaceId, job.id);
    const draft = await findDraft(tx, workspaceId, job.id);
    const published = (await findVersions(tx, workspaceId, job.id)).find((row) => row.status === "published");
    const publishCriteria =
      input.publishCriteria ?? draft?.publishCriteria ?? published?.publishCriteria ?? false;
    const stored = draft ? (await loadRubricCriteria([draft.id], tx)).get(draft.id)! : [];

    // A retried save finds its own result, whatever token it carries.
    if (
      draft &&
      (draft.publishCriteria ?? false) === publishCriteria &&
      contentHash(stored) === contentHash(input.criteria)
    ) {
      return { row: draft, changed: false };
    }
    await assertCurrent(draft, input.expectedUpdatedAt);
    if (!draft && input.expectedPublishedId !== undefined && input.expectedPublishedId !== (published?.id ?? null)) {
      throw new CriteriaError("conflict", { updatedAt: null });
    }

    // A link already in the draft survives the question being removed later.
    const known = new Set([...jobQuestions(job).map((q) => q.key), ...stored.map((c) => c.questionKey)]);
    const unknown = input.basedOnId
      ? undefined
      : input.criteria.find((item) => item.questionKey && !known.has(item.questionKey));
    if (unknown) throw new CriteriaError("unknown_question", { key: unknown.key });

    const id = draft?.id ?? randomUUID();
    // Strictly later than the token it replaces, even within one millisecond.
    const updatedAt = new Date(Math.max(Date.now(), (draft?.updatedAt.getTime() ?? 0) + 1));
    const values = {
      publishCriteria,
      createdById: caller.userId,
      updatedAt,
      basedOnId: input.basedOnId ?? draft?.basedOnId ?? published?.id ?? null,
    };
    const [row] = draft
      ? await tx.update(evaluationRubrics).set(values).where(eq(evaluationRubrics.id, id)).returning()
      : await tx
          .insert(evaluationRubrics)
          .values({
            ...values,
            id,
            workspaceId,
            jobId: job.id,
            status: "draft",
            configHash: `draft:${id}`,
            version: await nextVersion(tx, workspaceId, job.id),
          })
          .returning();
    await writeCriteria(tx, id, input.criteria);
    return { row: row!, changed: true };
  });
}

export async function saveDraft(
  jobId: string,
  criteria: unknown,
  expectedUpdatedAt: string | null,
  options: { publishCriteria?: boolean; expectedPublishedId?: string | null } = {},
  access?: ActorAccess,
): Promise<CriteriaDraft> {
  const caller = await authorize("jobs:edit", jobId, access);
  const { row, changed } = await writeDraft(caller, {
    // Named one by one: a server action forwards whatever the client sent.
    publishCriteria: options.publishCriteria === undefined ? undefined : options.publishCriteria === true,
    expectedPublishedId: options.expectedPublishedId,
    criteria: parseCriteria(criteria),
    expectedUpdatedAt,
  });
  if (changed) await audit(caller, "criteria.draft_saved", { rubricId: row.id });
  return toDraft(row, await findVersions(db, caller.workspaceId, jobId));
}

/** Replace the draft with the content of a published version. */
export async function restoreVersion(
  jobId: string,
  rubricId: string,
  expectedUpdatedAt: string | null,
  access?: ActorAccess,
): Promise<CriteriaDraft> {
  const caller = await authorize("jobs:edit", jobId, access);
  const source = (await findVersions(db, caller.workspaceId, jobId)).find((row) => row.id === rubricId);
  if (!source) throw new CriteriaError("not_found");
  const criteria = (await loadRubricCriteria([source.id])).get(source.id)!;
  const { row, changed } = await writeDraft(caller, {
    criteria,
    expectedUpdatedAt,
    publishCriteria: source.publishCriteria ?? false,
    basedOnId: source.id,
  });
  if (changed) await audit(caller, "criteria.restored", { rubricId: row.id, fromVersion: source.version });
  return toDraft(row, await findVersions(db, caller.workspaceId, jobId));
}

export async function discardDraft(
  jobId: string,
  expectedUpdatedAt?: string,
  access?: ActorAccess,
): Promise<{ discarded: boolean }> {
  const caller = await authorize("jobs:edit", jobId, access);
  const discarded = await db.transaction(async (tx) => {
    await lockCriteria(tx, caller.workspaceId, jobId);
    const draft = await findDraft(tx, caller.workspaceId, jobId);
    if (!draft) return false;
    if (expectedUpdatedAt !== undefined) await assertCurrent(draft, expectedUpdatedAt);
    await tx
      .delete(evaluationRubrics)
      .where(and(scopedTo(caller.workspaceId, jobId), eq(evaluationRubrics.status, "draft")));
    return true;
  });
  if (discarded) await audit(caller, "criteria.draft_discarded", {});
  return { discarded };
}

export type PublishResult = {
  rubricId: string;
  version: number;
  /** False when the draft was identical to the version already published. */
  changed: boolean;
};

export async function publishDraft(
  jobId: string,
  input: { expectedUpdatedAt: string; note?: string | null; publishCriteria?: boolean },
  access?: ActorAccess,
): Promise<PublishResult> {
  const caller = await authorize("jobs:edit", jobId, access);
  const { workspaceId, userId } = caller;
  const note = input.note?.trim() || null;
  if (note && note.length > 500) throw new CriteriaError("invalid", { issues: ["note: at most 500 characters"] });

  const { result, event } = await db.transaction(async (tx) => {
    await lockCriteria(tx, workspaceId, jobId);
    const draft = await findDraft(tx, workspaceId, jobId);
    if (!draft) throw new CriteriaError("no_draft");
    await assertCurrent(draft, input.expectedUpdatedAt);
    const criteria = (await loadRubricCriteria([draft.id], tx)).get(draft.id)!;
    if (criteria.length === 0) throw new CriteriaError("invalid", { issues: ["criteria: empty"] });

    const configHash = contentHash(criteria);
    const publishCriteria = input.publishCriteria ?? draft.publishCriteria ?? false;
    const [same] = await tx
      .select()
      .from(evaluationRubrics)
      .where(and(scopedTo(workspaceId, jobId), eq(evaluationRubrics.configHash, configHash)))
      .limit(1);
    const release = {
      status: "published",
      publishedAt: new Date(),
      publishedById: userId,
      note,
      publishCriteria,
      updatedAt: new Date(),
    };

    if (same?.status === "published") {
      // Nothing scoring reads changes; only what candidates may see can.
      await tx
        .update(evaluationRubrics)
        .set({ publishCriteria, updatedAt: new Date() })
        .where(eq(evaluationRubrics.id, same.id));
      await tx.delete(evaluationRubrics).where(eq(evaluationRubrics.id, draft.id));
      return { result: { rubricId: same.id, version: same.version, changed: false }, event: null };
    }

    await tx
      .update(evaluationRubrics)
      .set({ status: "archived", updatedAt: new Date() })
      .where(and(scopedTo(workspaceId, jobId), eq(evaluationRubrics.status, "published")));

    let published: { id: string; version: number };
    if (same) {
      // Identical to an earlier version: that version, and its scores, are current again.
      await tx.update(evaluationRubrics).set(release).where(eq(evaluationRubrics.id, same.id));
      await tx.delete(evaluationRubrics).where(eq(evaluationRubrics.id, draft.id));
      published = same;
    } else {
      const version = await nextVersion(tx, workspaceId, jobId, draft.id);
      await tx
        .update(evaluationRubrics)
        .set({ ...release, version, configHash })
        .where(eq(evaluationRubrics.id, draft.id));
      published = { id: draft.id, version };
    }
    const persisted = await persistDomainEvent(tx, {
      name: "criteria.published",
      workspaceId,
      actorId: userId,
      aggregateType: "job",
      aggregateId: jobId,
      payload: {
        job: { id: jobId },
        rubric: { id: published.id, version: published.version },
        actorId: userId,
      },
    });
    return {
      result: { rubricId: published.id, version: published.version, changed: true },
      event: persisted,
    };
  });

  await audit(caller, "criteria.published", result);
  if (event) {
    try {
      await publishPersistedDomainEvents([event]);
      await emitWebhookEvent(workspaceId, "criteria.published", event.payload, {
        skipDomainEvent: true,
        eventId: event.eventId,
        actorId: userId,
      });
    } catch (error) {
      log.error({ error, jobId }, "criteria.published delivery failed");
    }
  }
  return result;
}

export type PublishImpact = {
  /** Stored scores of this job. */
  scored: number;
  /** Of those, how many publishing the draft would leave on other criteria. */
  outdated: number;
  /** Outdated scores of applications still active. */
  outdatedActive: number;
};

export async function getPublishImpact(jobId: string, access?: ActorAccess): Promise<PublishImpact> {
  const { workspaceId } = await authorize("jobs:view", jobId, access);
  const draft = await findDraft(db, workspaceId, jobId);
  let targetId: string | null = null;
  let unchanged = !draft;
  if (draft) {
    const criteria = (await loadRubricCriteria([draft.id])).get(draft.id)!;
    const same = (await findVersions(db, workspaceId, jobId)).find(
      (row) => row.configHash === contentHash(criteria),
    );
    targetId = same?.id ?? null;
    unchanged = same?.status === "published";
  }
  const outdated = unchanged
    ? sql`false`
    : sql`${aiEvaluations.rubricId} is distinct from ${targetId}`;
  const [row] = await db
    .select({
      scored: sql<number>`count(*)::int`,
      outdated: sql<number>`count(*) filter (where ${outdated})::int`,
      outdatedActive: sql<number>`count(*) filter (where ${outdated} and ${applications.status} = 'active')::int`,
    })
    .from(aiEvaluations)
    .innerJoin(applications, eq(applications.id, aiEvaluations.applicationId))
    .where(and(eq(aiEvaluations.workspaceId, workspaceId), eq(aiEvaluations.jobId, jobId)));
  return row!;
}

/** A proposal. Nothing is stored until a person saves it as the draft. */
export type SuggestedCriterion = EffectiveRubricCriterion & {
  from: "job_description" | "ai";
  /** The line of the posting it came from, for rule-based suggestions. */
  sentence: string | null;
};

export type CriteriaSuggestions = {
  suggestions: SuggestedCriterion[];
  /** Why an AI proposal that was asked for is missing. */
  aiProblem: "not_configured" | "failed" | "limit" | null;
};

function postingText(job: Job): string {
  return [
    job.description,
    ...legacyAwareSections(job).map((section) => `${section.title}\n${section.body}`),
  ]
    .join("\n")
    .replace(/<\/(p|li|h[1-6]|div|ul|ol)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\n ]*/g, "\n")
    .trim();
}

function suggestion(
  input: EvaluationCriterionInput,
  from: SuggestedCriterion["from"],
  sentence: string | null,
): SuggestedCriterion | null {
  // A proposal is never a must-have, a disqualifier or private: a person decides.
  const parsed = criteriaListSchema.safeParse([input]);
  return parsed.success ? { ...toEffectiveCriteria(parsed.data)[0]!, from, sentence } : null;
}

function ruleSuggestions(text: string): SuggestedCriterion[] {
  return extractRequirementCandidates(text).flatMap((candidate) => {
    const governed = toSuggestedCriterion(candidate);
    const item = suggestion(
      {
        label: governed.label.slice(0, 120),
        type: governed.type === "experience_duration" ? "experience_years" : governed.type,
        importance: governed.importance,
        weight: governed.weight,
        aliases: [],
        minimumValue: governed.minimumMonths ? Math.min(50, Math.round(governed.minimumMonths / 12)) : null,
        minimumEducationLevelRank: governed.minimumEducationLevelRank ?? null,
        isKnockout: false,
        excluded: false,
        sourceProvenance: governed.provenance,
      },
      "job_description",
      governed.provenance?.rawText ?? null,
    );
    return item ? [item] : [];
  });
}

export async function suggestFromJob(
  jobId: string,
  options: { ai?: boolean } = {},
  access?: ActorAccess,
): Promise<CriteriaSuggestions> {
  const caller = await authorize("jobs:edit", jobId, access);
  const text = postingText(caller.job);
  const rules = ruleSuggestions(text);
  let proposals: SuggestedCriterion[] = [];
  let aiProblem: CriteriaSuggestions["aiProblem"] = null;
  if (options.ai) {
    await enforceRateLimit(`ai:suggest-criteria:${caller.userId}`, { limit: 10, windowMs: 10 * 60_000 });
    const config = await getWorkspaceAiConfig(caller.workspaceId);
    if (!config) aiProblem = "not_configured";
    else {
      try {
        const proposed = await suggestCriteriaWithAI(config, {
          title: caller.job.title,
          text,
          workspaceId: caller.workspaceId,
          userId: caller.userId,
          jobId,
        });
        proposals = proposed.flatMap((item) => {
          const next = suggestion(
            {
              label: item.label.trim().slice(0, 120),
              type: item.type,
              importance: "preferred",
              weight: 50,
              aliases: item.aliases.map((alias) => alias.trim().slice(0, 80)).filter(Boolean).slice(0, 5),
              description: item.description?.slice(0, 1000) ?? null,
              minimumValue:
                item.type === "experience_years" && item.minimumYears !== null
                  ? Math.min(50, Math.max(0, Math.round(item.minimumYears)))
                  : null,
              isKnockout: false,
              excluded: false,
            },
            "ai",
            null,
          );
          return next ? [next] : [];
        });
      } catch (error) {
        log.warn({ jobId, error: error instanceof Error ? error.name : "unknown" }, "AI criteria proposal failed");
        aiProblem = isAiLimitError(error) ? "limit" : "failed";
      }
    }
    if (proposals.length > 0) await audit(caller, "criteria.suggested_ai", { count: proposals.length });
  }
  const seen = new Set<string>();
  const taken = new Set<string>();
  const suggestions = [...proposals, ...rules].flatMap((item) => {
    const label = item.label.toLowerCase();
    if (seen.has(label)) return [];
    seen.add(label);
    let key = item.key;
    for (let n = 2; taken.has(key); n += 1) key = `${item.key}-${n}`;
    taken.add(key);
    return [{ ...item, key }];
  });
  return { suggestions: suggestions.slice(0, MAX_CRITERIA), aiProblem };
}

/**
 * For job duplication, after the caller's own checks: the source's published
 * version becomes the new job's draft. Nothing is published.
 */
export async function copyPublishedCriteriaAsDraft(input: {
  workspaceId: string;
  sourceJobId: string;
  jobId: string;
  userId: string;
}): Promise<void> {
  const source = (await findVersions(db, input.workspaceId, input.sourceJobId)).find(
    (row) => row.status === "published",
  );
  if (!source) return;
  const criteria = (await loadRubricCriteria([source.id])).get(source.id)!;
  if (criteria.length === 0) return;
  await db.transaction(async (tx) => {
    await lockCriteria(tx, input.workspaceId, input.jobId);
    const [target] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.id, input.jobId), eq(jobs.workspaceId, input.workspaceId)))
      .limit(1);
    if (!target || (await findDraft(tx, input.workspaceId, input.jobId))) return;
    const id = randomUUID();
    await tx.insert(evaluationRubrics).values({
      id,
      workspaceId: input.workspaceId,
      jobId: input.jobId,
      status: "draft",
      configHash: `draft:${id}`,
      version: await nextVersion(tx, input.workspaceId, input.jobId),
      publishCriteria: source.publishCriteria ?? false,
      createdById: input.userId,
      updatedAt: new Date(),
    });
    await writeCriteria(tx, id, criteria);
  });
}
