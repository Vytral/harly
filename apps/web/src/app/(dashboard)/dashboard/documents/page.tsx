import type { Route } from "next";
import { redirect } from "next/navigation";

import { DocumentsHub } from "@/features/documents/DocumentsHub";
import { getDocumentLibrary } from "@/features/documents/data";
import { getDocumentSummary, getDocumentTarget, listDocumentsPage } from "@/features/documents/list";
import { parseDocumentFilter } from "@/features/documents/list-filter";
import { countWorkflowsUsingTemplates, listWorkflowDocumentTemplates } from "@/features/document-templates/data";
import { DocumentTemplatesManager } from "@/features/document-templates/DocumentTemplatesManager";
import { can, requireAnyPagePermission } from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.nav.documents");
}

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAnyPagePermission(["documents:read", "templates:manage"]);
  const [canReadDocuments, canManageTemplates] = await Promise.all([
    can("documents:read"),
    can("templates:manage"),
  ]);
  if (!canReadDocuments && !canManageTemplates) redirect("/dashboard" as Route);

  const { documentId, view, ...filters } = await searchParams;
  if (typeof documentId === "string" && documentId) {
    if (!canReadDocuments) redirect("/dashboard/documents?view=templates" as Route);
    redirect(`/dashboard/documents/${documentId}` as Route);
  }
  if (view === "templates" || !canReadDocuments) {
    if (!canManageTemplates) redirect("/dashboard/documents" as Route);
    const templates = await listWorkflowDocumentTemplates();
    const usage = await countWorkflowsUsingTemplates(templates.map((template) => template.id));
    return (
      <DocumentTemplatesManager
        templates={templates}
        usage={usage}
        canReadDocuments={canReadDocuments}
        canGenerate={await can("documents:manage")}
      />
    );
  }

  const filter = parseDocumentFilter(filters);
  const linked = filter.candidateId
    ? ({ type: "candidate", id: filter.candidateId } as const)
    : filter.jobId
      ? ({ type: "job", id: filter.jobId } as const)
      : null;
  const [library, page, summary, linkedTarget] = await Promise.all([
    getDocumentLibrary(),
    listDocumentsPage(filter),
    getDocumentSummary(),
    linked ? getDocumentTarget(linked.type, linked.id) : null,
  ]);
  return (
    <DocumentsHub
      library={library}
      page={page}
      summary={summary}
      linkedTarget={linkedTarget}
      canManageTemplates={canManageTemplates}
    />
  );
}
