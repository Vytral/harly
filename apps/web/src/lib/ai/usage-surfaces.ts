/**
 * How `ai_usage_events.surface` says where a row's tokens come from. A plain
 * surface was reported by the provider. Safe to import on the client.
 */

/** Held for a call that has not reported back: the tokens are an estimate. */
export const RESERVED_PREFIX = "reserved:";
/** The provider reported no usage (common with local models): estimated. */
export const ESTIMATED_PREFIX = "estimated:";

export function parseSurface(stored: string): { surface: string; state: "reported" | "estimated" | "reserved" } {
  if (stored.startsWith(RESERVED_PREFIX)) return { surface: stored.slice(RESERVED_PREFIX.length), state: "reserved" };
  if (stored.startsWith(ESTIMATED_PREFIX)) return { surface: stored.slice(ESTIMATED_PREFIX.length), state: "estimated" };
  return { surface: stored, state: "reported" };
}
