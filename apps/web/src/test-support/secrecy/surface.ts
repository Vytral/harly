/** How a surface is registered. See README.md. */

import type { World } from "./worlds";

/**
 * When the surface starts to differ for a candidate who is going to hear of the
 * rejection: `after` once its email is due, `swept` once the cron jobs that run
 * behind it did their work, `never` when it carries nothing about applications.
 */
export type Reveals = "after" | "swept" | "never";


export type Coverage = {
  /** Files under `src/app`, without the leading `app/`. */
  routes?: string[];
  /** Server actions, as `path/under/features#name`. */
  actions?: string[];
  /** Email outbox kinds that reach a candidate. */
  emails?: string[];
  /** Candidate-visible automation action types. */
  automations?: string[];
};

export type Surface = {
  name: string;
  covers: Coverage;
  reveals: Reveals;
  /** Changes the world, the same way in both. Runs after every read surface. */
  acts?: boolean;
  /** Too slow to repeat: only checked while the rejection is held. */
  heldOnly?: boolean;
  /**
   * Everything the candidate could notice. Import product code inside, so the
   * registry test can read this file without a database.
   */
  observe: (world: World) => Promise<unknown>;
};

export const defineSurface = (surface: Surface): Surface => surface;
