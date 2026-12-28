"use server";

import { revalidatePath } from "next/cache";

import { assertNotDemo } from "@/features/demo/assert-not-demo";

import {
  setSubscription,
  updateMyNotificationPreferences,
  type NotificationPreferencesPatch,
} from "./preferences";
import { getFollowState, type FollowState, type FollowTarget } from "./follow";
import type { SubscriptionState, CategoryPreferences } from "./settings";
import { saveTeamNotificationDefaults } from "./team-defaults";

export async function saveMyNotificationPreferencesAction(patch: NotificationPreferencesPatch) {
  assertNotDemo();
  const preferences = await updateMyNotificationPreferences(patch);
  revalidatePath("/account");
  return preferences;
}

export async function saveTeamNotificationDefaultsAction(input: {
  from: CategoryPreferences;
  to: CategoryPreferences;
}) {
  assertNotDemo();
  const result = await saveTeamNotificationDefaults(input);
  if (result.ok) revalidatePath("/settings/notifications");
  return result;
}

export async function setFollowAction(input: {
  target: FollowTarget;
  state: SubscriptionState | null;
}): Promise<FollowState> {
  assertNotDemo();
  await setSubscription({ ...input.target, state: input.state });
  return getFollowState(input.target);
}
