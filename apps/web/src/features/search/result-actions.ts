import type { CandidateActionId } from "@/components/dashboard/shortcuts/candidate-actions";
import type { Permission } from "@/features/workspaces/permissions";

/** Someone a result row stands for. */
export type ResultTarget = {
  candidateId: string;
  /** Set for an application row, so its dialogs open on that application. */
  applicationId: string | null;
  name: string;
};

export type ResultActionId =
  | "open"
  | "copyLink"
  | Exclude<CandidateActionId, "reject" | "evaluate">
  | "addToPool"
  | "assignJob";

/**
 * What may be done from a result, in menu order. Offering is not authorizing:
 * each action ends in the page, dialog or server function that checks again.
 */
const RESULT_ACTIONS: ReadonlyArray<{ id: ResultActionId; needs: readonly Permission[] }> = [
  { id: "open", needs: [] },
  { id: "copyLink", needs: [] },
  { id: "email", needs: ["collab:write"] },
  { id: "note", needs: ["collab:write"] },
  { id: "schedule", needs: ["collab:write"] },
  { id: "followUp", needs: ["tasks:write"] },
  { id: "move", needs: ["candidates:move"] },
  { id: "owner", needs: ["candidates:edit"] },
  { id: "addToPool", needs: ["candidates:edit"] },
  { id: "assignJob", needs: ["candidates:edit", "jobs:view"] },
];

export function resultActionsFor(permissions: readonly Permission[]): ResultActionId[] {
  return RESULT_ACTIONS.filter((action) =>
    action.needs.every((permission) => permissions.includes(permission)),
  ).map((action) => action.id);
}

export function resultPath(target: ResultTarget): string {
  const path = `/dashboard/candidates/${target.candidateId}`;
  return target.applicationId ? `${path}?application=${target.applicationId}` : path;
}
