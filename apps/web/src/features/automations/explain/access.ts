import "server-only";

import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { resolveRunSubjects } from "../activity/subjects";
import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";

/** Whether this application's automatic score is still blind to the viewer. */
export async function scoresHidden(actor: WorkspaceSearchActor, applicationId: string | null): Promise<boolean> {
  if (!applicationId) return false;
  return (await hiddenScoreApplicationIds(actor, [applicationId])).has(applicationId);
}

/** Drops score-like keys from an event payload a blinded viewer is shown. */
export function withoutScores<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutScores) as T;
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !/score|recommendation|rating|verdict/i.test(key))
        .map(([key, item]) => [key, withoutScores(item)]),
    ) as T;
  }
  return value;
}

/**
 * Whether the viewer may open the records a step or an event is about: the same
 * answer for one that is out of scope, erased or unknown.
 */
export async function maySee(
  actor: WorkspaceSearchActor,
  target: { candidateId: string | null; applicationId: string | null; jobId?: string | null },
): Promise<boolean> {
  if (!target.candidateId && !target.applicationId && !target.jobId) return true;
  if ((target.candidateId || target.applicationId) && !actorHasPermission(actor, "candidates:view")) return false;
  const subjects = await resolveRunSubjects(actor, [
    { id: "subject", triggerEvent: "", triggerPayload: { jobId: target.jobId ?? undefined }, candidateId: target.candidateId, applicationId: target.applicationId },
  ]);
  return subjects.get("subject")!.subject.kind === "record";
}
