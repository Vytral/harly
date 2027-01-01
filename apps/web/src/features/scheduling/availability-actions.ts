"use server";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { getWorkspaceContext } from "@/features/workspaces/context";

import {
  AvailabilityError,
  getAvailability,
  getDefaultHours,
  saveAvailability,
  saveDefaultHours,
  type AvailabilityContext,
  type DefaultHoursView,
} from "./availability";
import type {
  AvailabilityInput,
  AvailabilityResult,
  AvailabilityView,
  DefaultHoursInput,
} from "./availability-shared";

async function run<T>(work: (ctx: AvailabilityContext) => Promise<T>): Promise<AvailabilityResult<T>> {
  const { organization, user } = await getWorkspaceContext();
  try {
    return { ok: true, data: await work({ workspaceId: organization.id, actorUserId: user.id }) };
  } catch (error) {
    if (error instanceof AvailabilityError) return { ok: false, error: error.code };
    throw error;
  }
}

export async function loadAvailabilityAction(
  userId: string,
): Promise<AvailabilityResult<AvailabilityView>> {
  return run((ctx) => getAvailability(ctx, userId));
}

export async function saveAvailabilityAction(
  userId: string,
  input: AvailabilityInput,
): Promise<AvailabilityResult<AvailabilityView>> {
  return run((ctx) => saveAvailability(ctx, userId, input));
}

export async function loadDefaultHoursAction(): Promise<AvailabilityResult<DefaultHoursView>> {
  return run(getDefaultHours);
}

export async function saveDefaultHoursAction(
  input: DefaultHoursInput,
): Promise<AvailabilityResult<DefaultHoursView>> {
  assertNotDemo();
  return run((ctx) => saveDefaultHours(ctx, input));
}
