"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { createLogger } from "@/lib/logger";
import { emitRealtimeInvalidation } from "@/server/events/emit";
import { REALTIME_EVENTS } from "@/server/events/registry";

import {
  closeFollowUps,
  FollowUpError,
  getFollowUpState,
  setFollowUp,
  type FollowUp,
  type FollowUpState,
} from "./follow-up";
import { keepAlive } from "@harly/db/background";

const log = createLogger("follow-ups");

const id = z.string().uuid();

const setSchema = z.object({
  applicationId: id,
  dueDate: z.iso.date(),
  wakeOnReply: z.boolean().default(false),
  note: z.string().trim().max(2000).nullable().optional(),
  ownerId: z.string().min(1).optional(),
});

const finishSchema = z.object({ applicationId: id, taskId: id });

type Failure = { success: false; error: string };

async function failure(error: unknown): Promise<Failure> {
  const t = await getTranslations("features.followUps.errors");
  if (error instanceof FollowUpError) return { success: false, error: t(error.key) };
  if (!(error instanceof z.ZodError)) log.error(error, "follow-up action failed");
  return { success: false, error: t("failed") };
}

async function caller() {
  const { organization } = await requirePermission("tasks:write");
  return { actor: await resolveSearchActor(), workspaceId: organization.id };
}

function refresh(workspaceId: string) {
  revalidatePath("/dashboard", "layout");
  keepAlive(emitRealtimeInvalidation({
    eventName: REALTIME_EVENTS.DASHBOARD_INVALIDATE,
    workspaceId,
    payload: { area: "tasks" },
  }).catch(() => undefined), "emitRealtimeInvalidation");
}

export async function getFollowUpStateAction(
  applicationId: string,
): Promise<{ success: true; state: FollowUpState; userId: string } | Failure> {
  try {
    const { actor } = await caller();
    return {
      success: true,
      state: await getFollowUpState(actor, id.parse(applicationId)),
      userId: actor.userId,
    };
  } catch (error) {
    return failure(error);
  }
}

export async function setFollowUpAction(
  input: z.input<typeof setSchema>,
): Promise<{ success: true; followUp: FollowUp } | Failure> {
  try {
    const parsed = setSchema.parse(input);
    const { actor, workspaceId } = await caller();
    const t = await getTranslations("features.followUps");
    const result = await setFollowUp(actor, parsed, {
      title: (name) => t("taskTitle", { name }),
    });
    if (result.changed) refresh(workspaceId);
    return { success: true, followUp: result.followUp };
  } catch (error) {
    return failure(error);
  }
}

export async function finishFollowUpAction(
  input: z.input<typeof finishSchema>,
): Promise<{ success: true } | Failure> {
  try {
    const parsed = finishSchema.parse(input);
    const { actor, workspaceId } = await caller();
    await closeFollowUps(actor, { ...parsed, outcome: "completed" });
    refresh(workspaceId);
    return { success: true };
  } catch (error) {
    return failure(error);
  }
}
