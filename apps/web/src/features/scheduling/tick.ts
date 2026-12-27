import "server-only";

/**
 * What the two interview cron routes share: each tick stops taking new work
 * after its budget, and takes it from workspaces in turn, so one with a long
 * backlog cannot starve the others. What is left waits for the next tick.
 */
export const TICK_BUDGET_MS = 20_000;
export const TICK_BATCH = 50;

export type TickOptions = {
  now?: Date;
  /** Tests only: leave every other workspace's rows alone. */
  only?: { workspaceId: string };
  budgetMs?: number;
  limit?: number;
};

export function deadline(options: TickOptions): () => boolean {
  const until = Date.now() + (options.budgetMs ?? TICK_BUDGET_MS);
  return () => Date.now() >= until;
}
