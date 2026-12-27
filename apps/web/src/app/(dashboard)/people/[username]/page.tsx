import { notFound, permanentRedirect } from "next/navigation";

import {
  getProfileByIdAction,
  getProfileByUsernameAction,
  listPersonJobsAction,
} from "@/features/people/actions";
import { PersonProfile } from "@/features/people/PersonProfile";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { InterviewAvailabilitySection } from "@/features/scheduling/InterviewAvailabilitySection";

export const dynamic = "force-dynamic";

type PersonPageProps = {
  params: Promise<{ username: string }>;
};

export default async function PersonPage({ params }: PersonPageProps) {
  const { user } = await requirePagePermission("members:read");
  // The segment is a username, or the user id of a member who has none.
  const { username: segment } = await params;
  const handle = decodeURIComponent(segment);
  const result = await getProfileByUsernameAction(handle);

  if (result.kind === "redirect") {
    permanentRedirect(`/people/${result.username}`);
  }

  const profile = result.kind === "found" ? result.profile : await getProfileByIdAction(handle);
  if (!profile) notFound();
  // A member who has since picked a username is shown at that address.
  if (result.kind === "not_found" && profile.username) {
    permanentRedirect(`/people/${profile.username}`);
  }

  const jobs = await listPersonJobsAction(profile.id);

  return (
    <div className="space-y-4">
      <PersonProfile profile={profile} jobs={jobs} />
      {/* Your own is edited in /account. */}
      {profile.id !== user.id ? <InterviewAvailabilitySection userId={profile.id} /> : null}
    </div>
  );
}
