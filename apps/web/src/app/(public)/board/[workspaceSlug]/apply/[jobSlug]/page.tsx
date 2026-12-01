import type { Metadata } from "next";

import { PublicApplyPage } from "@/features/applications/PublicApplyPage";
import { redirectRootWorkspaceBoard } from "@/lib/public-urls";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: true } };

export default async function BoardApplyPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string; jobSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceSlug, jobSlug } = await params;
  await redirectRootWorkspaceBoard(workspaceSlug, ["apply", jobSlug], await searchParams);
  return (
    <PublicApplyPage
      workspaceSlug={workspaceSlug}
      jobSlug={jobSlug}
      boardRoot={`/board/${workspaceSlug}`}
      legalBasePath={`/board/${workspaceSlug}/legal`}
    />
  );
}
