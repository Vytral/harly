import { CATALOG } from "../catalog/generated/client";

const TIME = new Set<string>(CATALOG.triggers.filter((entry) => entry.schedule).map((entry) => entry.id));

/** Started by the clock, not by something emitting an event. Client-safe. */
export function isTimeTrigger(id: string): boolean {
  return TIME.has(id);
}
