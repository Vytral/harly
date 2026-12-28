import { jobFeedResponse } from "@/features/job-feed/feed";
import { getPublicWorkspaceSlug } from "@/lib/public-workspace";

export const dynamic = "force-dynamic";

/** The job feed of the workspace served at the site root. */
export async function GET(request: Request) {
  return jobFeedResponse(await getPublicWorkspaceSlug(), request);
}
