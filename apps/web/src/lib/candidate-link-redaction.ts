/** A `/c/<token>` address wherever it appears: absolute, relative or percent-encoded. */
const CANDIDATE_LINK = /((?:\/|%2F)c(?:\/|%2F))[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/gi;

/**
 * Removes candidate link tokens from stored text. The inbox keeps what was sent
 * and what comes back, and a quoted reply would hand the team a working link.
 */
export function redactCandidateLinks<T extends string | null | undefined>(text: T): T {
  return (typeof text === "string" ? text.replace(CANDIDATE_LINK, "$1…") : text) as T;
}
