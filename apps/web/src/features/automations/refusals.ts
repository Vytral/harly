/** Why a run was recorded without ever starting. */

/** The event came from an automation run that no longer exists. */
export const PARENT_RUN_MISSING = "PARENT_RUN_MISSING";
/** Automations starting each other reached the most runs one chain may have. */
export const CHAIN_RUN_LIMIT = "CHAIN_RUN_LIMIT";

export const MAX_CHAIN_RUNS = 50;

/** How long an event waits for its parent run, which may still be committing. */
export const PARENT_RUN_WAIT_MS = 10 * 60_000;
