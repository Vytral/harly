/**
 * Reading what a provider sent. Its types are never trusted: one wrong field
 * must not lose a record, let alone a run.
 */

/** A string that Postgres can store, or "" for anything else. */
export function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/\0|\p{Surrogate}/gu, "").trim() : "";
}

/** A record id: a short string or a number. */
export function id(value: unknown): string {
  const out = typeof value === "number" && Number.isFinite(value) ? String(value) : text(value);
  return out.length <= 200 ? out : "";
}

/** The objects of a list; anything else is dropped. */
export function records<T extends object = Record<string, unknown>>(value: unknown): T[] {
  return Array.isArray(value) ? value.filter((item): item is T => typeof item === "object" && item !== null) : [];
}
