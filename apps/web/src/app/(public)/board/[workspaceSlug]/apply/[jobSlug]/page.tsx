import type { Metadata } from "next";

import { PublicApplyPage } from "@/features/applications/PublicApplyPage";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: true } };

export default async function BoardApplyPage({
  params,
}: {
  params: Promise<{ workspaceSlug: string; jobSlug: string }>;
}) {
  const { workspaceSlug, jobSlug } = await params;
  return (
    <PublicApplyPage
      workspaceSlug={workspaceSlug}
      jobSlug={jobSlug}
      boardRoot={`/board/${workspaceSlug}`}
      legalBasePath={`/board/${workspaceSlug}/legal`}
    />
  );
}
