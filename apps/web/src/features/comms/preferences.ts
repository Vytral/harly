import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "@harly/api";
import {
  candidates,
  db,
  notificationPreferences,
  subscriptions,
  workspaceSettings,
} from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  requireCandidatePermission,
  requireJobPermission,
} from "@/features/workspaces/permissions-server";

import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_KINDS,
  type EmailMode,
  type NotificationCategory,
  type NotificationKind,
} from "./kinds";
import type { CategoryPreferences } from "./settings";

const kindsOf = (category: NotificationCategory): NotificationKind[] =>
  Object.values(NOTIFICATION_KINDS).filter((kind) => kind.category === category);

/**
 * What a person may choose for a category: the email modes of the kinds in it
 * that are not locked, and whether the in-app notice can be turned off.
 */
export function categoryOptions(category: NotificationCategory): {
  emailModes: EmailMode[];
  inAppLocked: boolean;
} {
  const kinds = kindsOf(category);
  return {
    emailModes: [...new Set(kinds.filter((k) => !k.emailLocked).flatMap((k) => k.emailModes))],
    inAppLocked: kinds.some((kind) => kind.inAppLocked),
  };
}

const minute = z.number().int().min(0).max(1439);

const isTimeZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

export const categoriesSchema = z
  .partialRecord(
    z.enum(NOTIFICATION_CATEGORIES),
    z.strictObject({
      inApp: z.boolean().optional(),
      email: z.enum(["now", "batch", "digest", "off"]).optional(),
    }),
  )
  .superRefine((categories, context) => {
    for (const [category, choice] of Object.entries(categories)) {
      const options = categoryOptions(category as NotificationCategory);
      if (choice?.inApp === false && options.inAppLocked) {
        context.addIssue({
          code: "custom",
          path: [category, "inApp"],
          message: "These notices cannot be turned off.",
        });
      }
      if (choice?.email && !options.emailModes.includes(choice.email)) {
        context.addIssue({
          code: "custom",
          path: [category, "email"],
          message: "This email option is not available here.",
        });
      }
    }
  });

const preferencesSchema = z
  .strictObject({
    /** Replaces every stored category choice. */
    categories: categoriesSchema,
    digestMinute: minute,
    digestDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).nullable(),
    quietStart: minute.nullable(),
    quietEnd: minute.nullable(),
    timezone: z.string().max(64).refine(isTimeZone, "Unknown time zone.").nullable(),
  })
  .partial()
  .refine(
    (value) =>
      (value.quietStart === undefined) === (value.quietEnd === undefined) &&
      (value.quietStart === null) === (value.quietEnd === null) &&
      (value.quietStart == null || value.quietStart !== value.quietEnd),
    { path: ["quietEnd"], message: "Set both ends of the quiet hours, or neither." },
  );

export type NotificationPreferencesPatch = z.input<typeof preferencesSchema>;

export type MyNotificationPreferences = {
  /** What the member chose; anything absent follows `teamDefaults`, then the built-in rule. */
  categories: CategoryPreferences;
  teamDefaults: CategoryPreferences;
  options: Record<NotificationCategory, ReturnType<typeof categoryOptions>>;
  digestMinute: number;
  digestDays: number[] | null;
  quietStart: number | null;
  quietEnd: number | null;
  timezone: string | null;
};

/** The signed-in member's own preferences; nobody else's can be asked for. */
export async function getMyNotificationPreferences(): Promise<MyNotificationPreferences> {
  const { organization, user } = await getWorkspaceContext();
  const [row] = await db
    .select()
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.workspaceId, organization.id),
        eq(notificationPreferences.userId, user.id),
      ),
    )
    .limit(1);
  const [workspace] = await db
    .select({ teamDefaults: workspaceSettings.teamNotificationDefaults })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, organization.id))
    .limit(1);
  return {
    categories: (row?.categories ?? {}) as CategoryPreferences,
    teamDefaults: (workspace?.teamDefaults ?? {}) as CategoryPreferences,
    options: Object.fromEntries(
      NOTIFICATION_CATEGORIES.map((category) => [category, categoryOptions(category)]),
    ) as MyNotificationPreferences["options"],
    digestMinute: row?.digestMinute ?? 480,
    digestDays: row?.digestDays ?? null,
    quietStart: row?.quietStart ?? null,
    quietEnd: row?.quietEnd ?? null,
    timezone: row?.timezone ?? null,
  };
}

/** Change the signed-in member's own preferences. Absent fields stay as they are. */
export async function updateMyNotificationPreferences(
  patch: NotificationPreferencesPatch,
): Promise<MyNotificationPreferences> {
  const parsed = preferencesSchema.safeParse(patch);
  if (!parsed.success) {
    throw ApiError.unprocessable(parsed.error.issues[0]!.message);
  }
  const { organization, user } = await getWorkspaceContext();
  const values = parsed.data as typeof notificationPreferences.$inferInsert;
  await db
    .insert(notificationPreferences)
    .values({ ...values, workspaceId: organization.id, userId: user.id })
    .onConflictDoUpdate({
      target: [notificationPreferences.workspaceId, notificationPreferences.userId],
      set: { ...parsed.data, updatedAt: new Date() },
    });
  return getMyNotificationPreferences();
}

const subscriptionSchema = z.union([
  z.strictObject({ jobId: z.uuid(), state: z.enum(["following", "muted"]).nullable() }),
  z.strictObject({ candidateId: z.uuid(), state: z.enum(["following", "muted"]).nullable() }),
]);

/**
 * Follow or mute a job or a candidate for the signed-in member; `state: null`
 * goes back to the default. Following needs access to the record.
 */
export async function setSubscription(input: z.input<typeof subscriptionSchema>): Promise<void> {
  const parsed = subscriptionSchema.safeParse(input);
  if (!parsed.success) throw ApiError.unprocessable("Choose one job or one candidate.");
  const target = parsed.data;
  const { organization, user } = await getWorkspaceContext();
  const column = "jobId" in target ? subscriptions.jobId : subscriptions.candidateId;
  const id = "jobId" in target ? target.jobId : target.candidateId;

  // Forgetting one's own choice needs no access to what it was about.
  if (target.state === null) {
    await db
      .delete(subscriptions)
      .where(
        and(
          eq(subscriptions.workspaceId, organization.id),
          eq(subscriptions.userId, user.id),
          eq(column, id),
        ),
      );
    return;
  }

  if ("jobId" in target) {
    await requireJobPermission("jobs:view", target.jobId);
  } else {
    // The permission check alone lets an unrestricted role through for any id.
    const [candidate] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, target.candidateId),
          eq(candidates.workspaceId, organization.id),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
        ),
      )
      .limit(1);
    if (!candidate) throw ApiError.notFound("Candidate not found.");
    await requireCandidatePermission("candidates:view", target.candidateId);
  }

  await db
    .insert(subscriptions)
    .values({
      workspaceId: organization.id,
      userId: user.id,
      ...("jobId" in target ? { jobId: id } : { candidateId: id }),
      state: target.state,
    })
    .onConflictDoUpdate({
      target: [subscriptions.workspaceId, subscriptions.userId, column],
      set: { state: target.state, updatedAt: new Date() },
    });
}
