import { APICallError } from "ai";

/**
 * Reduce a provider error to something safe to show: an HTTP status, or a short
 * single-line message with key material redacted. Upstream response bodies are
 * never echoed, since a hostile or internal endpoint could use them to leak data
 * back to the caller (IA-13).
 */
export function redactTestError(error: unknown, apiKey: string, fallback: string): string {
  if (APICallError.isInstance(error)) {
    return typeof error.statusCode === "number" ? `HTTP ${error.statusCode}` : fallback;
  }
  const raw = error instanceof Error ? error.message : fallback;
  const cleaned = raw
    .replace(/(sk-)[A-Za-z0-9_-]{4,}/g, "$1***REDACTED***")
    .split(apiKey)
    .join("***REDACTED***")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned || fallback;
}
