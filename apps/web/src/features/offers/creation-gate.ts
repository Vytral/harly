import "server-only";

import { and, eq } from "drizzle-orm";

import { db, effectiveStageKind, jobStages, offers } from "@harly/db";

import {
  offerCreationBlock,
  phaseKind,
  type ApplicationStatus,
} from "@/features/applications/next-steps";
import type { OfferStatus } from "@/features/offers/shared";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The offer-creation gate of `features/applications/next-steps.ts`, read from
 * the database inside the caller's transaction (after it locked the
 * application): active, at an Offer-kind phase (a custom stage after Offer
 * counts), and no draft or sent offer. Every creation path calls it: the
 * dashboard action (also used by MCP and Harly AI) and the REST / automation
 * service. Null means the offer may be created.
 */
export async function offerCreationBlockInTx(
  tx: Tx,
  input: {
    workspaceId: string;
    application: {
      id: string;
      jobId: string;
      currentStageId: string | null;
      status: ApplicationStatus;
    };
  },
): Promise<{
  block: ReturnType<typeof offerCreationBlock>;
  /** Status of the open offer when `block` is `openOfferExists`. */
  openOfferStatus: OfferStatus | null;
}> {
  // Archived stages too: an application parked in an archived custom stage
  // still inherits the phase of the stage before it.
  const stages = await tx
    .select({
      id: jobStages.id,
      name: jobStages.name,
      kind: jobStages.kind,
      order: jobStages.order,
    })
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, input.workspaceId),
        eq(jobStages.jobId, input.application.jobId),
      ),
    );
  const existing = await tx
    .select({ status: offers.status })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        eq(offers.applicationId, input.application.id),
      ),
    );
  const phase = phaseKind({
    stages: stages.map((stage) => ({
      id: stage.id,
      order: stage.order,
      kind: effectiveStageKind(stage),
    })),
    currentStageId: input.application.currentStageId,
  });
  const offerStatuses = existing.map((row) => ({ status: row.status as OfferStatus }));
  const block = offerCreationBlock({
    status: input.application.status,
    phase,
    offers: offerStatuses,
  });
  return {
    block,
    openOfferStatus:
      block === "openOfferExists"
        ? (offerStatuses.find((offer) => offer.status === "draft" || offer.status === "sent")
            ?.status ?? null)
        : null,
  };
}

/** API message for a creation refused because the application is not at the offer step. */
export const OFFER_STAGE_REQUIRED_MESSAGE =
  "Offers can only be created once the application is at an Offer stage. Move it to the Offer stage first.";
