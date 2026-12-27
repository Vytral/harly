import type { Route } from "next";
import { notFound, redirect } from "next/navigation";
import { NativeSignWorkspace } from "@/features/documents/NativeSignWorkspace";
import { getDocumentAccess } from "@/features/documents/data";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("pages.titles.signDocument");
}

export default async function NativeSignPage({ params }: { params: Promise<{ documentId: string }> }) {
  await requirePagePermission("documents:read");
  const { documentId } = await params;
  const access = await getDocumentAccess(documentId);
  if (!access || access.level !== "manage") notFound();
  if (access.document.status !== "active" || access.document.signatureStatus !== "unsigned" || access.document.mimeType !== "application/pdf") {
    redirect(`/dashboard/documents/${documentId}` as Route);
  }
  return <NativeSignWorkspace documentId={access.document.id} documentName={access.document.name} />;
}
