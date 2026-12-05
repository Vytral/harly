import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { PublicApplyPage } from "@/features/applications/PublicApplyPage";
import { getPublicWorkspaceSlug } from "@/lib/public-workspace";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: true } };

type ApplyPageProps = {
  params: Promise<{ slug: string }>;
};

/** Site-root entry to the hosted application page (the public workspace's own domain). */
export default async function ApplyPage({ params }: ApplyPageProps) {
  const { slug } = await params;
  const workspaceSlug = await getPublicWorkspaceSlug();
  if (!workspaceSlug) notFound();

  return (
    <PublicApplyPage workspaceSlug={workspaceSlug} jobSlug={slug} boardRoot="/" />
  );
}
