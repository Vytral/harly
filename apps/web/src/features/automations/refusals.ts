/** Why a run was recorded without ever starting. */

/** The event came from an automation run that no longer exists. */
export const PARENT_RUN_MISSING = "PARENT_RUN_MISSING";
/** Automations starting each other reached the most runs one chain may have. */
export const CHAIN_RUN_LIMIT = "CHAIN_RUN_LIMIT";

/** The event's data cannot be processed, so it never will be. */
export const EVENT_PAYLOAD_UNREADABLE = "EVENT_PAYLOAD_UNREADABLE";

/** Every code of a run that was recorded without starting. */
export const REFUSED_RUN_CODES = [PARENT_RUN_MISSING, CHAIN_RUN_LIMIT, EVENT_PAYLOAD_UNREADABLE] as const;

export const MAX_CHAIN_RUNS = 50;

/**
 * The runs of one chain are counted over this long. A chain that keeps
 * multiplying gets there in minutes; one that lives for months because a
 * candidate keeps replying never does.
 */
export const CHAIN_WINDOW_MS = 24 * 60 * 60_000;

/** How deeply an inbound webhook body may nest objects and lists. */
export const MAX_WEBHOOK_DEPTH = 32;
/** A stored event deeper than this is not processed at all. */
export const MAX_EVENT_DEPTH = 200;

/** Without recursion, so that no depth can overflow the check itself. */
export function deeperThan(value: unknown, limit: number): boolean {
  const open: [unknown, number][] = [[value, 1]];
  for (let next = open.pop(); next; next = open.pop()) {
    const [item, depth] = next;
    if (!item || typeof item !== "object") continue;
    if (depth > limit) return true;
    for (const child of Object.values(item)) open.push([child, depth + 1]);
  }
  return false;
}

/**
 * Whether trying again cannot help: the data itself overflows the stack or is
 * refused by the database (SQLSTATE classes 22 and 54).
 */
export function cannotEverWork(error: unknown): boolean {
  if (error instanceof RangeError) return true;
  const code = (error as { code?: unknown; cause?: { code?: unknown } } | null)?.code
    ?? (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^(22|54)[0-9A-Z]{3}$/.test(code);
}

/** How long an event waits for its parent run, which may still be committing. */
export const PARENT_RUN_WAIT_MS = 10 * 60_000;
