import "server-only";

import { getTranslations } from "@/i18n/server";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { toSafeCsv } from "@/lib/csv";

import { itemMessage } from "./messages";
import { ImportError } from "./errors";
import * as service from "./service";

/** What happened to every record, safe to open in a spreadsheet. Null when the run is not the viewer's to see. */
export async function resultsFile(runId: string): Promise<string | null> {
  const context = await getWorkspaceContext();
  let items: Awaited<ReturnType<typeof service.exportImportItems>>;
  try {
    items = await service.exportImportItems({ workspaceId: context.organization.id, userId: context.user.id }, runId);
  } catch (error) {
    if (error instanceof ImportError) return null;
    throw error;
  }
  const t = await getTranslations("features.importRuns");
  const reasons = new Map<string, Promise<string>>();
  const reason = (namespace: "reasons" | "undoReasons", code: string | null) => {
    if (!code) return Promise.resolve("");
    const key = `${namespace}.${code}`;
    let text = reasons.get(key);
    if (!text) reasons.set(key, (text = itemMessage(namespace, code)));
    return text;
  };
  const rows = [[t("preview.row"), t("preview.email"), t("preview.outcome"), t("results.reason"), t("results.keptBecause")]];
  for (const item of items) {
    rows.push([
      String(item.row ?? ""),
      item.email ?? "",
      t(`results.outcome.${item.outcome}`),
      await reason("reasons", item.reason),
      await reason("undoReasons", item.undo?.action === "keep" ? item.undo.reason : null),
    ]);
  }
  // The mark makes Excel read accents.
  return `﻿${toSafeCsv(rows)}`;
}
