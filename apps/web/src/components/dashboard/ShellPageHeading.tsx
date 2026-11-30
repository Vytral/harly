"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { allNavItems } from "@/components/dashboard/nav-items";
import { usePageTitle } from "@/components/dashboard/PageTitleContext";
import { PageHeader } from "@/components/ui/PageHeader";

/**
 * Page title for routes that don't render their own heading. The old top bar
 * carried the section name as an h1; with the header now holding only
 * navigation, this keeps every page titled. A page can supply a title through
 * `<PageTitle>`; otherwise the leaf nav item flagged `shellTitle` whose href
 * matches the route exactly provides it. Pages that ship their own PageHeader
 * are untouched. Renders the shared PageHeader, so the title looks the same.
 */
export function ShellPageHeading() {
  const t = useTranslations("shell.nav");
  const pathname = usePathname();
  const { title: contextTitle } = usePageTitle();

  const navTitle = allNavItems().find(
    (item) => item.shellTitle && item.href === pathname,
  )?.messageKey;
  const title = contextTitle || (navTitle ? t(navTitle) : undefined);
  if (!title) return null;

  return <PageHeader title={title} className="mb-5" />;
}
