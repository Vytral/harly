import { notFound } from "next/navigation";

import { getWorkflowDocumentTemplate } from "@/features/document-templates/data";
import { DocumentTemplateEditorPage } from "@/features/document-templates/DocumentTemplateEditorPage";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle, recordTitle } from "@/lib/page-title";
import { can } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ templateId: string }> }): Promise<Metadata> {
  const { templateId } = await params;
  if (templateId === "new") return pageTitle("pages.titles.newDocumentTemplate");
  return recordTitle("pages.titles.documentTemplate", async () =>
    (await can("templates:manage")) ? (await getWorkflowDocumentTemplate(templateId))?.name : null);
}

export default async function WorkflowDocumentTemplateEditorRoute({
  params,
}: {
  params: Promise<{ templateId: string }>;
}) {
  await requirePagePermission("templates:manage");
  const { templateId } = await params;
  const template =
    templateId === "new" ? null : await getWorkflowDocumentTemplate(templateId);
  if (templateId !== "new" && !template) notFound();
  return <DocumentTemplateEditorPage template={template} />;
}
