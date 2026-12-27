import "server-only";

import { getMemberPermissions } from "@/features/workspaces/member-permissions";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { localDateKey } from "@/features/reports/window";

import { getAvailability } from "./availability";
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
  const view = await getAvailability({ workspaceId: organization.id, actorUserId: user.id }, userId);
  return (
    <InterviewAvailabilityEditor
      initial={view}
      self={self}
      today={localDateKey(new Date(), view.zone.timeZone)}
      timeZones={["UTC", ...Intl.supportedValuesOf("timeZone")]}
    />
  );
}
