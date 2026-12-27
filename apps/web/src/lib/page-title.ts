import "server-only";

import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

/** Tab title of a staff page, from a full message key. */
export async function pageTitle(key: string): Promise<Metadata> {
  const t = await getTranslations();
  return { title: t(key as never) };
}

/**
 * A record's page: its name when `name` yields one for this viewer, otherwise
 * the generic title. A title never fails the page.
 */
export async function recordTitle(
  fallbackKey: string,
  name: () => Promise<string | null | undefined>,
): Promise<Metadata> {
  const found = await name().catch(() => null);
  return found ? { title: found } : pageTitle(fallbackKey);
}

/** `<page> · <workspace>` for everything under a staff layout. */
export function workspaceTitleTemplate(workspaceName: string): NonNullable<Metadata["title"]> {
  return { template: `%s · ${workspaceName.replaceAll("%s", "")}`, default: "Harly" };
}
