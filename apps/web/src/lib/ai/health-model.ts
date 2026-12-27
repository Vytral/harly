/**
 * Pure rules for reporting AI provider calls to integration health. Kept free
 * of server-only imports so they are unit-tested directly.
 */

function statusOf(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  for (const value of [record.statusCode, record.status]) {
    if (typeof value === "number" && Number.isInteger(value)) return value;
  }
  return null;
}

/**
 * A caller cancelled the request (navigation, closed chat). Not a provider
 * failure, so it is not recorded. Timeouts (`TimeoutError`) still are.
 */
export function isCallerAbort(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

/**
 * The provider rejected the request itself: unknown model, unsupported
 * parameter, invalid schema. Every later call fails the same way, so the
 * workspace is put in the error state on the first failure instead of after
 * the usual streak. 401 and 429 are classified by the health model.
 */
export function aiFailureForceState(error: unknown): "error" | undefined {
  const status = statusOf(error);
  return status === 400 || status === 404 || status === 422 ? "error" : undefined;
}

const IDENTIFIER = /^[A-Za-z][\w.[\]-]{1,39}$/;

/** A provider's machine-readable code, never free text. */
function identifier(value: unknown): string | null {
  return typeof value === "string" && IDENTIFIER.test(value) && !/^(sk|pk|key|xai|AIza)[-_]?/.test(value) ? value : null;
}

const ANSWERED = "The AI provider answered";

/**
 * What is stored and shown about a failed AI call. Providers may quote the
 * request in their message, and the request holds candidate data, so only the
 * status and the provider's own codes are kept.
 */
export function aiFailureMessage(error: unknown): string {
  // Already emptied (scrub-error.ts): its message is this one.
  if (error instanceof Error && error.message.startsWith(ANSWERED)) return error.message;
  const record = (error ?? {}) as { name?: unknown; code?: unknown; data?: unknown; cause?: { code?: unknown } };
  const outer = record.data as { error?: unknown; code?: unknown } | null | undefined;
  const detail = (outer?.error && typeof outer.error === "object" ? outer.error : outer) as
    | Record<string, unknown>
    | null
    | undefined;
  const codes = [detail?.code, detail?.type, detail?.status, detail?.param].map(identifier).filter(Boolean);
  const status = statusOf(error);
  if (status !== null) {
    return `${ANSWERED} HTTP ${status}${codes.length ? ` (${[...new Set(codes)].join(", ")})` : ""}`;
  }
  const reason = identifier(record.cause?.code) ?? identifier(record.code) ?? identifier(record.name);
  return `No usable answer from the AI provider${reason ? ` (${reason})` : ""}`;
}
