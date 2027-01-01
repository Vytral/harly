import type { Application, ApplicationOutcome, Candidate, db } from "@harly/db";

import type {
  ApplicationChannel,
  ApplicationReceivedEmail,
} from "../create-application";

export type HookTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type TransitionSurface =
  | "dashboard"
  | "api"
  | "mcp"
  | "automation"
  | "ai_chat"
  | "portal"
  | "system";

/** Where a transition came from, when the caller says so. */
export type TransitionSource = {
  surface: TransitionSurface;
  bulkOperationId?: string;
};

export type ApplicationCreatedContext = {
  workspaceId: string;
  application: Application;
  candidate: Candidate;
  job: { id: string; title: string };
  channel: ApplicationChannel;
  /** `applications.source` as stored. */
  source: string;
  /** The candidate submitted it themselves. */
  selfServe: boolean;
  actorUserId: string | null;
  occurredAt: Date;
  /** Recipients and names of the "application received" emails. */
  received: ApplicationReceivedEmail;
};

export type ApplicationTransitionedContext = {
  workspaceId: string;
  /** The row after the transition. */
  application: Application;
  previousStatus: ApplicationOutcome;
  status: ApplicationOutcome;
  fromStageId: string;
  toStageId: string;
  stageChanged: boolean;
  statusChanged: boolean;
  /** Null for a system or candidate actor, and for a sibling withdrawal. */
  actorUserId: string | null;
  /** Set when the application was withdrawn because the candidate was hired elsewhere. */
  sibling: { hiredApplicationId: string; hiredJobId: string | null } | null;
  source: TransitionSource | null;
  /** When the candidate is due to hear of this rejection, if it is held. */
  heldRejectionUntil: Date | null;
  automationRunId: string | null;
  occurredAt: Date;
};

type HookPhases<Context> = {
  /** May write. A failure aborts the whole operation. Runs again on a retry. */
  inTransaction?(tx: HookTx, context: Context): Promise<void>;
  /**
   * Runs once the change is committed, awaited by the caller, so keep it quick.
   * A failure is logged and does not stop the other hooks. A crash between the
   * commit and this call loses it.
   */
  afterCommit?(context: Context, database: typeof db): Promise<void>;
};

export type ApplicationHook = {
  name: string;
  created?: HookPhases<ApplicationCreatedContext>;
  transitioned?: HookPhases<ApplicationTransitionedContext>;
};
