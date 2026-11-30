import "server-only";

import { db } from "@harly/db";

import {
  finishTransitionEffects,
  withdrawSiblingApplicationsForHireInTx,
  type SiblingWithdrawal,
} from "@/features/applications/transitions";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type { SiblingWithdrawal };

/**
 * Withdraw every other active application of a hired candidate, inside the
 * caller's transaction. The behavior is the application-transition core's
 * (`features/applications/transitions.ts`): each sibling moves to its job's
 * withdrawn stage with history, activity and events, and its open offers are
 * closed with their e-sign envelopes voided. Siblings are a consequence of the
 * hire, not the actor's decision, so they are recorded without an actor and
 * regardless of the actor's job scope, with reason `hired_for_another_role`.
 * No candidate email or portal notification is sent for them.
 *
 * `actorUserId` is accepted for call-site compatibility and not recorded on
 * the siblings. Publish the result with `publishSiblingWithdrawals` after the
 * transaction commits.
 */
export async function withdrawSiblingApplicationsForHire(
  tx: Tx,
  input: {
    workspaceId: string;
    candidateId: string;
    hiredApplicationId: string;
    hiredJobId?: string;
    actorUserId?: string | null;
  },
): Promise<SiblingWithdrawal[]> {
  return withdrawSiblingApplicationsForHireInTx(tx, {
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    hiredApplicationId: input.hiredApplicationId,
    hiredJobId: input.hiredJobId,
  });
}

/**
 * After the hire committed: publish the siblings' events, send their webhooks
 * (awaited) and archive the DocuSeal requests of their closed offers.
 */
export async function publishSiblingWithdrawals(input: {
  workspaceId: string;
  actorUserId?: string | null;
  withdrawals: readonly SiblingWithdrawal[];
}): Promise<void> {
  await finishTransitionEffects({
    workspaceId: input.workspaceId,
    actorUserId: input.actorUserId ?? null,
    effects: input.withdrawals.map((withdrawal) => withdrawal.effects),
  });
}
