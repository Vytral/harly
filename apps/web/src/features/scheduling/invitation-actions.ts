"use server";

import { z } from "zod";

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
  type CreateInvitationInput,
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

// A server action takes whatever its caller sends: only these fields reach the service.
const offerSchema = {
  rules: z.unknown(),
  offeredSlots: z.array(z.strictObject({ start: z.string(), end: z.string() })).max(100).nullish(),
  holdSlots: z.boolean().optional(),
  sendEmail: z.boolean().optional(),
};
const createSchema = z.strictObject({
  ...offerSchema,
  applicationId: z.string().min(1).max(100),
  templateId: z.string().max(100).nullish(),
});
const updateSchema = z.strictObject(offerSchema);

const refused = { ok: false as const, error: "invalid" as const };

export async function createInvitationAction(input: CreateInvitationInput) {
  assertNotDemo();
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return refused;
  return run((ctx) => createInvitation(ctx, parsed.data));
}

export async function updateInvitationAction(
  invitationId: string,
  input: Parameters<typeof updateInvitation>[2],
) {
  assertNotDemo();
  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) return refused;
  return run((ctx) => updateInvitation(ctx, invitationId, parsed.data));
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
