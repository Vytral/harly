import "server-only";

import { getMemberPermissions } from "@/features/workspaces/member-permissions";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { localDateKey } from "@/features/reports/window";

import { getAvailability } from "./availability";
import { CalendarFeedCard } from "./CalendarFeedCard";
import { getCalendarFeed } from "./calendar-feeds";
import { InterviewAvailabilityEditor } from "./InterviewAvailabilityEditor";

/**
 * The editor for one person, or nothing when the viewer may not see it:
 * yourself with either interview permission, a colleague as an interview manager.
 */
export async function InterviewAvailabilitySection({ userId }: { userId: string }) {
  const { organization, user } = await getWorkspaceContext();
  const self = userId === user.id;
  const permissions = await getMemberPermissions(organization.id, user.id);
  if (
    !permissions.includes("interviews:manage") &&
    !(self && permissions.includes("interviews:feedback"))
  ) {
    return null;
  }
  const ctx = { workspaceId: organization.id, actorUserId: user.id };
  // A feed address is its owner's alone: nothing of it is shown to a manager.
  const [view, feed] = await Promise.all([
    getAvailability(ctx, userId),
    self ? getCalendarFeed(ctx) : null,
  ]);
  return (
    <>
      <InterviewAvailabilityEditor
        initial={view}
        self={self}
        today={localDateKey(new Date(), view.zone.timeZone)}
        timeZones={["UTC", ...Intl.supportedValuesOf("timeZone")]}
      />
      {feed ? <CalendarFeedCard initial={feed} /> : null}
    </>
  );
}
