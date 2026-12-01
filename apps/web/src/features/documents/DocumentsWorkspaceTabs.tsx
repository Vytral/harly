import type { Route } from "next";
import { useTranslations } from "next-intl";

import { LinkTabs } from "@/components/ui/tabs";

/**
 * Files and Templates, the two views of Documents, as underline tabs under the
 * page header (`PageHeader` `tabs`). A tab the viewer cannot open is left out;
 * with only one left, there is nothing to switch and no row is drawn.
 */
export function DocumentsWorkspaceTabs({
  active,
  canReadDocuments,
  canManageTemplates,
}: {
  active: "files" | "templates";
  canReadDocuments: boolean;
  canManageTemplates: boolean;
}) {
  const t = useTranslations("features.documents.documentsWorkspaceTabs");
  const items = [
    canReadDocuments
      ? { href: "/dashboard/documents" as Route, label: t("files"), active: active === "files" }
      : null,
    canManageTemplates
      ? { href: "/dashboard/documents?view=templates" as Route, label: t("templates"), active: active === "templates" }
      : null,
  ].filter((item): item is { href: Route; label: string; active: boolean } => item !== null);
  if (items.length < 2) return null;
  return <LinkTabs aria-label={t("label")} items={items} />;
}
