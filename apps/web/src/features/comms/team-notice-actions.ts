"use server";

import { z } from "zod";

import { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import { requireJobPermission } from "@/features/workspaces/permissions-server";

import { teamEmailDeliveryStatus } from "./delivery-status";

export type TeamNoticeOptions = {
  members: Array<{ userId: string; name: string }>;
  /** False until the team email job has ever run: no rule email would leave. */
  emailScheduled: boolean;
};

/** What the stage editor offers for "Also tell the team". */
export async function loadTeamNoticeOptionsAction(jobId: string): Promise<TeamNoticeOptions> {
  await requireJobPermission("jobs:edit", z.uuid().parse(jobId));
  const [members, delivery] = await Promise.all([
    listWorkspaceMembers(),
    teamEmailDeliveryStatus(),
  ]);
  return {
    members: members.map(({ userId, name, email }) => ({ userId, name: name || email })),
    emailScheduled: delivery.everScheduled,
  };
}
