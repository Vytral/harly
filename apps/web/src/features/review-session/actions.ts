"use server";

import { z } from "zod";
import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import { sessionTransitionActor } from "@/features/pipeline/session-actor";
import { listRejectionReasons, listRejectionTemplates } from "@/features/rejection-reasons/data";
import { BUILT_IN_REJECTION_TEMPLATE } from "@/features/rejection-reasons/shared";
import { actorHasPermission } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";

import { decideReview, undoReview } from "./decide";
import { getReviewHoldMinutes } from "./hold";
import { loadReviewSnapshot } from "./snapshot";
import {
  REVIEW_SESSION_LIMIT,
  type DecisionResult,
  type ReviewSessionData,
  type UndoResult,
} from "./shared";

const id = z.string().uuid();

const sourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("queue") }),
  z.object({ kind: z.literal("today") }),
  z.object({ kind: z.literal("stage"), jobId: id, stageId: id, search: z.string().max(4000).optional() }),
  z.object({ kind: z.literal("filter"), search: z.string().max(4000) }),
  z.object({ kind: z.literal("ids"), applicationIds: z.array(id).min(1).max(REVIEW_SESSION_LIMIT) }),
]);

const state = z.object({
  stageId: id,
  status: z.enum(["active", "hired", "rejected", "withdrawn"]),
});

const decisionSchema = z.object({
  applicationId: id,
  expected: state,
  decision: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("reject"),
      reasonCode: z.string().min(1).max(64),
      sendEmail: z.boolean(),
      templateId: id.nullable(),
      acknowledgeOfferWithdrawal: z.boolean().optional(),
    }),
    z.object({ kind: z.literal("move"), toStageId: id, notifyCandidate: z.boolean().optional() }),
  ]),
});

const undoSchema = z.object({
  applicationId: id,
  token: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("reject"), rejectionId: id, previous: state, current: state }),
    z.object({ kind: z.literal("move"), historyId: id, previous: state, current: state }),
  ]),
});

/** The people of a new session and what stays the same for all of them. */
export async function startReviewAction(source: unknown): Promise<ReviewSessionData> {
  const context = await requirePermission("candidates:view");
  const workspaceId = context.organization.id;
  const actor = await resolveSearchActor();
  const canReject = actorHasPermission(actor, "candidates:reject");
  const [snapshot, holdMinutes, [settings], reasons, templates, members] = await Promise.all([
    loadReviewSnapshot(actor, sourceSchema.parse(source)),
    getReviewHoldMinutes(workspaceId),
    db
      .select({
        portal: workspaceSettings.candidatePortalEnabled,
        status: workspaceSettings.portalShowApplicationStatus,
      })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .limit(1),
    canReject ? listRejectionReasons(workspaceId) : [],
    canReject ? listRejectionTemplates(workspaceId) : [],
    actorHasPermission(actor, "tasks:write") ? listWorkspaceMembers() : [],
  ]);
  return {
    workspaceId,
    userId: actor.userId,
    ...snapshot,
    holdMinutes,
    portalShowsStatus: Boolean(settings?.portal) && settings?.status !== false,
    rejection: canReject
      ? {
          reasons,
          templates,
          defaultTemplateId:
            templates.find((template) => template.isActive)?.id ?? BUILT_IN_REJECTION_TEMPLATE,
        }
      : null,
    members: members.map((member) => ({ userId: member.userId, name: member.name })),
    canAskFeedback: actorHasPermission(actor, "collab:write"),
  };
}

export async function decideReviewAction(input: unknown): Promise<DecisionResult> {
  const parsed = decisionSchema.parse(input);
  await requirePermission("candidates:view");
  return decideReview({
    ...parsed,
    actor: await resolveSearchActor(),
    transitionActor: await sessionTransitionActor(),
  });
}

export async function undoReviewAction(input: unknown): Promise<UndoResult> {
  const parsed = undoSchema.parse(input);
  await requirePermission("candidates:view");
  return undoReview({
    ...parsed,
    actor: await resolveSearchActor(),
    transitionActor: await sessionTransitionActor(),
  });
}
