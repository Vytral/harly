"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";

import type { ScheduleCalConfig } from "@/features/candidates/schedule-types";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { getWorkspaceCalStatus } from "@/lib/cal/config";

import { SchedulingError, type SchedulingContext } from "./access";
import { heldPeople, loadScheduleContext, type ScheduleContext } from "./context";
import { defaultTemplateFor, getJobInterviewType, setJobInterviewType } from "./defaults";
import type { SchedulingResult, SlotPreview } from "./invitation-shared";
import { previewSlots } from "./invitations";
import { archiveTemplate, createStarterTemplates, saveTemplate } from "./templates";

/** Thin: every service checks permission and job scope itself. */
async function run<T>(work: (ctx: SchedulingContext) => Promise<T>): Promise<SchedulingResult<T>> {
  const { organization, user } = await getWorkspaceContext();
  try {
    return { ok: true, data: await work({ workspaceId: organization.id, actorUserId: user.id }) };
  } catch (error) {
    if (error instanceof SchedulingError) return { ok: false, error: error.code };
    throw error;
  }
}

/** How far ahead the team sees free times when scheduling themselves. */
const FREE_TIME_DAYS = 28;

export async function scheduleContextAction(
  applicationId: string,
): Promise<SchedulingResult<ScheduleContext & { workspaceId: string; cal: ScheduleCalConfig }>> {
  return run(async (ctx) => {
    const context = await loadScheduleContext(ctx, applicationId);
    const cal = await getWorkspaceCalStatus(ctx.workspaceId);
    return {
      ...context,
      workspaceId: ctx.workspaceId,
      cal: { enabled: cal.enabled, bookingUrl: cal.bookingUrl },
    };
  });
}

/** When all of these people are free by their interview hours and Harly's calendar. */
export async function freeTimesAction(input: {
  applicationId: string;
  userIds: string[];
  durationMins: number;
}): Promise<SchedulingResult<SlotPreview>> {
  return run((ctx) =>
    previewSlots(ctx, {
      applicationId: input.applicationId,
      all: true,
      rules: {
        v: 1,
        type: "screening",
        mode: "video",
        durationMins: input.durationMins,
        minNoticeMins: 0,
        horizonDays: FREE_TIME_DAYS,
        bufferBeforeMins: 0,
        bufferAfterMins: 0,
        groups: [{ mode: "all", userIds: [...new Set(input.userIds)] }],
      },
    }),
  );
}

export async function heldPeopleAction(input: {
  userIds: string[];
  startsAt: string;
  durationMins: number;
}): Promise<SchedulingResult<string[]>> {
  return run((ctx) =>
    heldPeople(ctx, { ...input, startsAt: new Date(input.startsAt) }),
  );
}

export async function defaultTemplateAction(applicationId: string) {
  return run((ctx) => defaultTemplateFor(ctx, applicationId));
}

export async function saveTemplateAction(input: Parameters<typeof saveTemplate>[1]) {
  assertNotDemo();
  return run(async (ctx) => {
    const saved = await saveTemplate(ctx, input);
    revalidatePath("/settings/hiring");
    return saved.id;
  });
}

export async function archiveTemplateAction(templateId: string) {
  assertNotDemo();
  return run(async (ctx) => {
    await archiveTemplate(ctx, templateId);
    revalidatePath("/settings/hiring");
    return null;
  });
}

export async function createStarterTemplatesAction() {
  assertNotDemo();
  return run(async (ctx) => {
    const t = await getTranslations("features.scheduling.types.starters");
    const made = await createStarterTemplates(ctx, [
      { name: t("screening"), type: "screening", durationMins: 30 },
      { name: t("technical"), type: "technical", durationMins: 60 },
      { name: t("final"), type: "final", durationMins: 45 },
    ]);
    revalidatePath("/settings/hiring");
    return made;
  });
}

export async function getJobInterviewTypeAction(jobId: string) {
  return run((ctx) => getJobInterviewType(ctx, jobId));
}

export async function setJobInterviewTypeAction(jobId: string, templateId: string | null) {
  assertNotDemo();
  return run(async (ctx) => {
    await setJobInterviewType(ctx, jobId, templateId);
    return null;
  });
}
