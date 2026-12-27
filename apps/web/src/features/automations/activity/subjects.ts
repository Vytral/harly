import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import { applications, candidates, db, jobs } from "@harly/db";

import {
  candidateScopeSql,
  isUnrestrictedScope,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";

import { targetFromTrigger } from "../catalog/support/runtime";
import type { RunSubject } from "./types";

export type SubjectSource = {
  id: string;
  candidateId: string | null;
  applicationId: string | null;
  triggerEvent: string;
  triggerPayload: unknown;
};

export type ResolvedSubject = {
  subject: RunSubject;
  /** The record the run would act on now: a merged candidate's survivor. */
  candidateId: string | null;
  applicationId: string | null;
  /** The payload still names a candidate who was merged into another. */
  merged: { from: string; to: string } | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: string | null | undefined) => (value && UUID.test(value) ? value : null);
const distinct = (values: (string | null)[]) => [...new Set(values.filter((v): v is string => v !== null))];

/**
 * Who each run is about, as the actor may see it. Names come from the records
 * as they are now, never from what the run stored.
 */
export async function resolveRunSubjects(
  actor: WorkspaceSearchActor,
  runs: SubjectSource[],
  database: typeof db = db,
): Promise<Map<string, ResolvedSubject>> {
  const { workspaceId } = actor;
  const restricted = !isUnrestrictedScope(actor.scope);
  const refs = runs.map((run) => {
    const target = targetFromTrigger((run.triggerPayload ?? {}) as Record<string, unknown>);
    return {
      run,
      payloadCandidateId: uuid(target.candidateId),
      candidateId: uuid(run.candidateId) ?? uuid(target.candidateId),
      applicationId: uuid(run.applicationId) ?? uuid(target.applicationId),
      jobId: uuid(target.jobId),
    };
  });

  const applicationIds = distinct(refs.map((ref) => ref.applicationId));
  const applicationRows = applicationIds.length
    ? await database
        .select({
          id: applications.id,
          candidateId: applications.candidateId,
          jobId: applications.jobId,
          visible: sql<boolean>`${jobScopeSql(actor) ?? sql`true`} and ${restricted ? sql`${jobs.deletedAt} is null` : sql`true`}`,
          title: jobs.title,
        })
        .from(applications)
        .innerJoin(jobs, and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, workspaceId)))
        .where(and(eq(applications.workspaceId, workspaceId), inArray(applications.id, applicationIds)))
    : [];
  const applicationById = new Map(applicationRows.map((row) => [row.id, row]));

  const jobIds = distinct(refs.map((ref) => (ref.applicationId || ref.candidateId ? null : ref.jobId)));
  const jobRows = jobIds.length
    ? await database
        .select({ id: jobs.id, title: jobs.title })
        .from(jobs)
        .where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.id, jobIds), jobScopeSql(actor)))
    : [];
  const jobById = new Map(jobRows.map((row) => [row.id, row]));

  const candidateIds = distinct([
    ...refs.map((ref) => ref.candidateId),
    ...refs.map((ref) => ref.payloadCandidateId),
    ...applicationRows.map((row) => row.candidateId),
  ]);
  const candidateRows = candidateIds.length
    ? await database
        .select({
          id: candidates.id,
          firstName: candidates.firstName,
          lastName: candidates.lastName,
          deletedAt: candidates.deletedAt,
          anonymizedAt: candidates.anonymizedAt,
          mergedIntoId: candidates.mergedIntoId,
          visible: sql<boolean>`${candidateScopeSql(actor, candidates.id) ?? sql`true`}`,
        })
        .from(candidates)
        .where(and(eq(candidates.workspaceId, workspaceId), inArray(candidates.id, candidateIds)))
    : [];
  const candidateById = new Map(candidateRows.map((row) => [row.id, row]));

  return new Map(
    refs.map(({ run, ...ref }) => {
      const application = ref.applicationId ? applicationById.get(ref.applicationId) : undefined;
      const candidateId = ref.candidateId ?? application?.candidateId ?? null;
      const payloadCandidate = ref.payloadCandidateId ? candidateById.get(ref.payloadCandidateId) : undefined;
      const merged =
        payloadCandidate?.mergedIntoId && candidateId && candidateId !== payloadCandidate.id
          ? { from: payloadCandidate.id, to: candidateId }
          : null;
      const resolved = (subject: RunSubject) =>
        [run.id, { subject, candidateId, applicationId: ref.applicationId, merged }] as const;
      const unseen = () => resolved(restricted ? { kind: "restricted" } : { kind: "removed" });

      if (ref.applicationId && !application?.visible) return unseen();
      if (candidateId) {
        const candidate = candidateById.get(candidateId);
        if (!candidate?.visible) return unseen();
        if (candidate.deletedAt || candidate.anonymizedAt) return resolved({ kind: "removed" });
        return resolved({
          kind: "record",
          candidate: {
            id: candidate.id,
            name: [candidate.firstName, candidate.lastName].filter(Boolean).join(" "),
          },
          job: application ? { id: application.jobId, title: application.title } : null,
        });
      }
      if (ref.jobId) {
        const job = jobById.get(ref.jobId);
        return job ? resolved({ kind: "record", candidate: null, job }) : unseen();
      }
      // Erasure empties the payload and the ids of the runs about a person.
      const emptied = Object.keys((run.triggerPayload ?? {}) as object).length === 0;
      return resolved(emptied && run.triggerEvent !== "webhook.received" ? { kind: "removed" } : { kind: "none" });
    }),
  );
}
