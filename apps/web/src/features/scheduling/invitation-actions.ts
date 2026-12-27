"use server";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import { getWorkspaceContext } from "@/features/workspaces/context";

import { SchedulingError, type SchedulingContext } from "./access";
import type { InvitationView, SchedulingResult, SlotPreview } from "./invitation-shared";
import {
  createInvitation,
  listInvitations,
  previewSlots,
  resendInvitation,
  revokeInvitation,
  updateInvitation,
} from "./invitations";
import { listTemplates } from "./templates";

/** Thin: the services check `interviews:manage` and the job scope. */
async function run<T>(work: (ctx: SchedulingContext) => Promise<T>): Promise<SchedulingResult<T>> {
  const { organization, user } = await getWorkspaceContext();
  try {
    return { ok: true, data: await work({ workspaceId: organization.id, actorUserId: user.id }) };
  } catch (error) {
    if (error instanceof SchedulingError) return { ok: false, error: error.code };
    throw error;
  }
}

export async function createInvitationAction(input: Parameters<typeof createInvitation>[1]) {
  assertNotDemo();
  return run((ctx) => createInvitation(ctx, input));
}

export async function updateInvitationAction(
  invitationId: string,
  input: Parameters<typeof updateInvitation>[2],
) {
  assertNotDemo();
  return run((ctx) => updateInvitation(ctx, invitationId, input));
}

export async function resendInvitationAction(invitationId: string) {
  assertNotDemo();
  return run((ctx) => resendInvitation(ctx, invitationId));
}

export async function revokeInvitationAction(invitationId: string) {
  assertNotDemo();
  return run((ctx) => revokeInvitation(ctx, invitationId));
}

export async function listInvitationsAction(
  filter: { candidateId?: string },
): Promise<SchedulingResult<InvitationView[]>> {
  return run((ctx) => listInvitations(ctx, filter));
}

export async function previewSlotsAction(
  input: Parameters<typeof previewSlots>[1],
): Promise<SchedulingResult<SlotPreview>> {
  return run((ctx) => previewSlots(ctx, input));
}

/** What the invite form needs beyond the applications. */
export async function invitationFormDataAction() {
  return run(async (ctx) => {
    const templates = await listTemplates(ctx);
    const members = await listWorkspaceMembers();
    return { templates, members: members.map((m) => ({ userId: m.userId, name: m.name })) };
  });
}
