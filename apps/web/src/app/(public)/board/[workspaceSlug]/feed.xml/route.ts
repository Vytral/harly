import { jobFeedResponse } from "@/features/job-feed/feed";
import { redirectRootWorkspaceBoard } from "@/lib/public-urls";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ workspaceSlug: string }> }) {
  const { workspaceSlug } = await params;
  // The root workspace's feed lives at /jobs.xml.
  await redirectRootWorkspaceBoard(workspaceSlug, ["feed.xml"]);
  return jobFeedResponse(workspaceSlug, request);
}
