import type { getCandidateProfile } from "@/features/candidates/data";
import type { CandidateReferrals } from "@/features/candidates/referrals/CandidateReferrals";
import type { listJobOptions } from "@/features/jobs/data";
import type { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";
import type { ComponentProps } from "react";
import { defineServerSlot } from "@/lib/slots";

type Profile = NonNullable<Awaited<ReturnType<typeof getCandidateProfile>>>;

/** What the server page knows when it renders its sections. */
export type CandidatePageContext = {
  workspaceId: string;
  currentUserId: string;
  candidate: Profile["candidate"];
  fullName: string;
  tags: Profile["tags"];
  referrals: ComponentProps<typeof CandidateReferrals>["referrals"];
  jobOptions: Awaited<ReturnType<typeof listJobOptions>>;
  members: Awaited<ReturnType<typeof listWorkspaceMembers>>;
  applications: Profile["applications"];
  focusedApplication: Profile["applications"][number] | null;
  activity: Array<Omit<Profile["activity"][number], "createdAt"> & { createdAt: string }>;
  aiConfigured: boolean;
  permissions: {
    canCollaborate: boolean;
    canEditCandidates: boolean;
    canDeleteCandidates: boolean;
    canExportAccess: boolean;
  };
};

/** `header`: chips under the name. `main`: above the tabs. `side`: right column. */
export type CandidatePageRegion = "header" | "main" | "side";

export function definePageSection<Data = undefined>(
  slot: Parameters<typeof defineServerSlot<CandidatePageRegion, CandidatePageContext, Data>>[0],
) {
  return defineServerSlot(slot);
}
