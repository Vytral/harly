import type { StageKind } from "@harly/db/stage-kind";

import type { JobStageOption } from "@/features/pipeline/stage-options";

export type { JobStageOption };

/**
 * The profile acts on ONE application at a time: the "application in focus".
 * It lives in the URL (`?application=<id>`) so the header, the decision bar,
 * the tabs, the summary card and a shared link all agree, and a refresh keeps
 * it. Pure helpers only; the server page resolves it and the client updates it.
 */

export const FOCUS_PARAM = "application";

export type FocusableApplication = {
  id: string;
  status: "active" | "hired" | "rejected" | "withdrawn";
  appliedAt: string | Date;
};

function time(value: string | Date) {
  return new Date(value).getTime();
}

/**
 * The application the profile opens on. An explicit, valid choice wins (the
 * URL, or the row the recruiter came from). Otherwise the most recent ACTIVE
 * application, because that is where there is something left to do; a candidate
 * with only finished applications opens on the most recent one.
 */
export function pickFocusedApplication<T extends FocusableApplication>(
  applications: readonly T[],
  requestedIds: readonly (string | null | undefined)[] = [],
): T | null {
  for (const id of requestedIds) {
    const requested = id ? applications.find((application) => application.id === id) : undefined;
    if (requested) return requested;
  }
  const newestFirst = [...applications].sort(
    (a, b) => time(b.appliedAt) - time(a.appliedAt),
  );
  return (
    newestFirst.find((application) => application.status === "active") ??
    newestFirst[0] ??
    null
  );
}

/** Same list with the focused application first, for consumers that default to the first one. */
export function focusFirst<T>(
  items: readonly T[],
  focusedId: string | null,
  idOf: (item: T) => string,
): T[] {
  if (!focusedId) return [...items];
  const focused = items.find((item) => idOf(item) === focusedId);
  return focused ? [focused, ...items.filter((item) => item !== focused)] : [...items];
}

/** Query string with the focus set (or cleared), keeping every other param. */
export function withFocusParam(search: string, applicationId: string | null): string {
  const params = new URLSearchParams(search);
  if (applicationId) params.set(FOCUS_PARAM, applicationId);
  else params.delete(FOCUS_PARAM);
  const next = params.toString();
  return next ? `?${next}` : "";
}

/** An application's job and where it stands, as the profile's tabs and bars need it. */
export type ProfileApplicationOption = {
  applicationId: string;
  workspaceId: string;
  jobId: string;
  jobTitle: string;
  currentStageId: string | null;
  currentStageName: string | null;
  /** Kind of the current stage; decisions follow it, never the name. */
  stageKind: StageKind | null;
  status: FocusableApplication["status"];
  ownerId: string | null;
  ownerName: string | null;
  ownerImage?: string | null;
};
