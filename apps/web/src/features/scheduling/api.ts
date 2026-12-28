import "server-only";

/**
 * Invitations, interview types and slots as REST v1 and MCP offer them. The
 * booking link lets whoever holds it book or cancel: it is added only for a
 * caller that may manage the invitation, and is never stored, logged or audited.
 */
import { ApiError } from "@harly/api";

import { SchedulingError, type SchedulingContext } from "./access";
import type { SchedulingErrorCode } from "./invitation-shared";
import {
  createInvitation,
  getInvitation,
  pageInvitations,
  previewSlots,
  resendInvitation,
  revokeInvitation,
  updateInvitation,
  type InvitationRecord,
} from "./invitations";
import { listTemplates, saveTemplate } from "./templates";

const ERRORS: Record<SchedulingErrorCode, (message: string) => ApiError> = {
  forbidden: ApiError.forbidden,
  not_found: ApiError.notFound,
  invalid: ApiError.unprocessable,
  invalid_people: ApiError.unprocessable,
  application_closed: ApiError.unprocessable,
  not_open: ApiError.conflict,
  already_open: ApiError.conflict,
  slot_taken: ApiError.conflict,
  type_in_use: ApiError.conflict,
};

const MESSAGES: Record<SchedulingErrorCode, string> = {
  forbidden: "Managing interviews is required.",
  not_found: "Not found.",
  invalid: "Those booking rules are not valid.",
  invalid_people: "Every person of the invitation must be an active member.",
  application_closed: "This application no longer takes bookings.",
  not_open: "This invitation is no longer open.",
  already_open: "Another invitation of this type is already open for this application.",
  slot_taken: "One of those times is no longer free.",
  type_in_use: "This interview type is the default on jobs outside your access.",
};

/** Turns what scheduling refuses into the API's errors. */
export async function scheduled<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof SchedulingError) throw ERRORS[error.code](MESSAGES[error.code]);
    throw error;
  }
}

export function presentInvitation(record: InvitationRecord, options: { withLink: boolean }) {
  return {
    id: record.id,
    applicationId: record.applicationId,
    candidateId: record.candidateId,
    jobId: record.jobId,
    templateId: record.templateId,
    state: record.state,
    rules: record.rules,
    offeredSlots: record.offeredSlots,
    holdsTimes: record.holdsTimes,
    /** What the candidate wrote when asking for other times. */
    candidateNote: record.note,
    rescheduleCount: record.rescheduleCount,
    startsAt: record.startsAt,
    createdAt: record.createdAt.toISOString(),
    expiresAt: record.expiresAt,
    bookingUrl: options.withLink ? record.bookingUrl : null,
  };
}

export type ApiInvitation = ReturnType<typeof presentInvitation>;

type Slots = string[] | undefined;
const asSlots = (starts: Slots) => starts?.map((start) => ({ start, end: start }));

export async function listInvitationsForApi(
  ctx: SchedulingContext,
  filter: Parameters<typeof pageInvitations>[1],
  page: Parameters<typeof pageInvitations>[2],
) {
  return scheduled(pageInvitations(ctx, filter, page));
}

export const getInvitationForApi = (ctx: SchedulingContext, id: string) => scheduled(getInvitation(ctx, id));

export async function createInvitationForApi(
  ctx: SchedulingContext,
  input: {
    applicationId: string;
    templateId?: string;
    rules?: unknown;
    offeredSlots?: Slots;
    holdSlots?: boolean;
    sendEmail?: boolean;
  },
) {
  if (!input.templateId && !input.rules) {
    throw ApiError.unprocessable("Send a templateId or the booking rules.");
  }
  const { invitation, created, emailSent } = await scheduled(
    createInvitation(ctx, { ...input, offeredSlots: asSlots(input.offeredSlots) }),
  );
  return { record: await getInvitationForApi(ctx, invitation.id), created, emailSent };
}

export async function resendInvitationForApi(ctx: SchedulingContext, id: string) {
  const { emailSent } = await scheduled(resendInvitation(ctx, id));
  return { record: await getInvitationForApi(ctx, id), emailSent };
}

/** Gives the same link a new time to answer, counted from now. */
export async function extendInvitationForApi(
  ctx: SchedulingContext,
  id: string,
  input: { expiryDays?: number; sendEmail?: boolean },
) {
  const current = await getInvitationForApi(ctx, id);
  const { emailSent } = await scheduled(
    updateInvitation(ctx, id, {
      rules: { ...current.rules, ...(input.expiryDays ? { expiryDays: input.expiryDays } : {}) },
      offeredSlots: asSlots(current.offeredSlots ?? undefined),
      holdSlots: current.holdsTimes,
      sendEmail: input.sendEmail ?? false,
    }),
  );
  return { record: await getInvitationForApi(ctx, id), emailSent };
}

export async function revokeInvitationForApi(ctx: SchedulingContext, id: string) {
  await scheduled(revokeInvitation(ctx, id));
  return getInvitationForApi(ctx, id);
}

export const listTemplatesForApi = (ctx: SchedulingContext) => scheduled(listTemplates(ctx));

async function templateFor(ctx: SchedulingContext, id: string) {
  const template = (await listTemplatesForApi(ctx)).find((entry) => entry.id === id);
  if (!template) throw ApiError.notFound("Interview type not found.");
  return template;
}

export async function saveTemplateForApi(
  ctx: SchedulingContext,
  input: { id?: string; name?: string; publicName?: string | null; rules?: unknown },
) {
  const current = input.id ? await templateFor(ctx, input.id) : null;
  return scheduled(
    saveTemplate(ctx, {
      id: input.id,
      name: input.name ?? current?.name ?? "",
      publicName: input.publicName === undefined ? (current?.publicName ?? null) : input.publicName,
      rules: input.rules ?? current?.rules,
    }),
  );
}

/** The times an invitation would offer now. No names: ids and why someone has none. */
export async function slotsForApi(
  ctx: SchedulingContext,
  input: { applicationId: string; templateId?: string; rules?: unknown; from?: string; to?: string },
) {
  const rules = input.rules ?? (input.templateId ? (await templateFor(ctx, input.templateId)).rules : undefined);
  if (!rules) throw ApiError.unprocessable("Send a templateId or the booking rules.");
  const preview = await scheduled(previewSlots(ctx, { applicationId: input.applicationId, rules, all: true }));
  const from = input.from ? Date.parse(input.from) : -Infinity;
  const to = input.to ? Date.parse(input.to) : Infinity;
  const slots = preview.slots.filter((slot) => Date.parse(slot) >= from && Date.parse(slot) <= to);
  return {
    slots,
    candidateTimeZone: preview.candidateTimeZone,
    reason: preview.reason,
    people: preview.people.map((person) => ({ userId: person.userId, reason: person.reason })),
  };
}
