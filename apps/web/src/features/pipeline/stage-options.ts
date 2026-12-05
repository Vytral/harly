import type { StageKind } from "@harly/db/stage-kind";

/** An active stage of a job's pipeline, as menus and steppers need it. */
export type JobStageOption = {
  id: string;
  name: string;
  /** What the stage means; decisions follow it, never the name. */
  kind: StageKind;
  order: number;
  /** The stage suggests emailing the candidate who moves into it. */
  candidateUpdatesEnabled?: boolean;
};
