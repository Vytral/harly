import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, workspaceSettings } from "@harly/db";

import { DocumentDetailView } from "@/features/documents/DocumentDetailView";
import { getDocumentDetail } from "@/features/documents/data";
import { getDocumentSignatureTimeline } from "@/features/documents/native-signature-actions";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { recordTitle } from "@/lib/page-title";
import { getDocumentTitleName } from "@/features/documents/page-title";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ documentId: string }> }): Promise<Metadata> {
  const { documentId } = await params;
  return recordTitle("pages.titles.document", () => getDocumentTitleName(documentId));
}

export default async function DocumentDetailPage({
  params,
}: {
  params: Promise<{ documentId: string }>;
}) {
  await requirePagePermission("documents:read");
  const { documentId } = await params;
  const [bundle, context] = await Promise.all([getDocumentDetail(documentId), getWorkspaceContext()]);
  if (!bundle) notFound();
  // Settings > Signature > "Signing timeline" turns on the readable history.
  const [settings] = await db
    .select({ timelineEnabled: workspaceSettings.signatureTimelineEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, context.organization.id))
    .limit(1);
  const signatureTimeline = settings?.timelineEnabled
    ? await getDocumentSignatureTimeline(documentId)
    : null;

  return (
    <DocumentDetailView bundle={bundle} signatureTimeline={signatureTimeline} />
  );
}
