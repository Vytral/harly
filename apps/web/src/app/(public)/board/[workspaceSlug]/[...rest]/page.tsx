import { notFound } from "next/navigation";

import { redirectRootWorkspaceBoard } from "@/lib/public-urls";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ workspaceSlug: string; rest: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Any other path under a board. For the workspace served at the site root it
 * moves permanently to the same path at the root (`/board/<slug>/legal` →
 * `/legal`); everything else is a 404, as before.
 */
export default async function BoardFallbackPage({ params, searchParams }: Props) {
  const { workspaceSlug, rest } = await params;
  await redirectRootWorkspaceBoard(workspaceSlug, rest, await searchParams);
  notFound();
}
