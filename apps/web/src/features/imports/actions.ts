"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { createLogger } from "@/lib/logger";
import { getWorkspaceContext } from "@/features/workspaces/context";

import { ImportError } from "./errors";
import { itemMessage as message, providerText } from "./messages";
import * as service from "./service";
import { ProviderError } from "./sources/http";
import { IMPORT_HISTORY_PAGE, type ImportItemFilter, type ImportPreviewFilter, type ImportRunView } from "./types";
import { tickImports } from "./worker";

/**
 * The browser's way into import runs (contract for the import screens). The
 * data functions in `service.ts` do the authorization.
 */

const log = createLogger("imports");

export type ImportActionResult<T> =
  | ({ success: true } & T)
  | { success: false; code: string; error: string; runId?: string };

async function actor(): Promise<service.ImportActor> {
  const context = await getWorkspaceContext();
  return { workspaceId: context.organization.id, userId: context.user.id };
}

async function run<T extends object>(work: (who: service.ImportActor) => Promise<T>): Promise<ImportActionResult<T>> {
  try {
    return { success: true, ...(await work(await actor())) };
  } catch (error) {
    if (error instanceof ImportError) {
      return { success: false, code: error.code, error: await message("errors", error.code), runId: error.runId };
    }
    if (error instanceof ProviderError) {
      return { success: false, code: "invalid_credentials", error: await providerText(error.message) };
    }
    log.error({ error }, "import action failed");
    return { success: false, code: "failed", error: await message("errors", "failed") };
  }
}

/** Starts working at once instead of at the scheduler's next tick. */
function kick(runId: string) {
  after(() => tickImports({ runId }).catch((error) => log.error({ error, runId }, "import kick failed")));
}

async function localized(view: ImportRunView): Promise<ImportRunView> {
  return view.errorCode ? { ...view, errorMessage: await message("runErrors", view.errorCode) } : view;
}

export async function createImportRunAction(input: service.CreateImportInput) {
  return run(async (who) => {
    const created = await service.createImportRun(who, input);
    kick(created.runId);
    return created;
  });
}

export async function appendImportRowsAction(runId: string, rows: { rowNumber: number; values: Record<string, string> }[]) {
  return run(async (who) => {
    await service.appendImportRows(who, runId, rows);
    return {};
  });
}

export async function startImportRunAction(runId: string, changes: { triggerAutomations?: boolean; includeResumes?: boolean } = {}) {
  return run(async (who) => {
    await service.startImportRun(who, runId, changes);
    kick(runId);
    return {};
  });
}

export async function pauseImportRunAction(runId: string) {
  return run(async (who) => {
    await service.pauseImportRun(who, runId);
    return {};
  });
}

export async function resumeImportRunAction(runId: string, input: { credentials?: Record<string, string> } = {}) {
  return run(async (who) => {
    await service.resumeImportRun(who, runId, input);
    kick(runId);
    return {};
  });
}

export async function cancelImportRunAction(runId: string) {
  return run(async (who) => {
    await service.cancelImportRun(who, runId);
    revalidatePath("/dashboard/candidates");
    return {};
  });
}

export async function forgetImportCredentialsAction(runId: string) {
  return run(async (who) => {
    await service.forgetImportCredentials(who, runId);
    return {};
  });
}

export async function retryFailedImportItemsAction(runId: string, input: { credentials?: Record<string, string> } = {}) {
  return run(async (who) => {
    await service.retryFailedImportItems(who, runId, input);
    kick(runId);
    return {};
  });
}

export async function getImportRunAction(runId: string) {
  return run(async (who) => ({ run: await localized(await service.getImportRun(who, runId)) }));
}

export async function listImportRunsAction(offset = 0) {
  return run(async (who) => {
    const views = await service.listImportRuns(who, IMPORT_HISTORY_PAGE, offset);
    return { runs: await Promise.all(views.map(localized)), hasMore: views.length === IMPORT_HISTORY_PAGE };
  });
}

export async function listImportItemsAction(
  runId: string,
  options: { filter?: ImportItemFilter; cursor?: number | null; limit?: number } = {},
) {
  return run(async (who) => {
    const page = await service.listImportItems(who, runId, options);
    const items = await Promise.all(
      page.items.map(async (item) => ({
        ...item,
        reasonMessage: item.reason ? await message("reasons", item.reason) : null,
        undo: item.undo && {
          ...item.undo,
          reasonMessage: item.undo.reason ? await message("undoReasons", item.undo.reason) : null,
        },
      })),
    );
    return { items, nextCursor: page.nextCursor };
  });
}

export async function previewImportRunAction(runId: string) {
  return run(async (who) => ({ preview: await service.previewImportRun(who, runId) }));
}

export async function listImportPreviewRowsAction(
  runId: string,
  options: { filter?: ImportPreviewFilter; cursor?: number | null; limit?: number } = {},
) {
  return run(async (who) => {
    const page = await service.listImportPreviewRows(who, runId, options);
    const rows = await Promise.all(
      page.rows.map(async (row) => ({ ...row, reasonMessage: row.reason ? await message("reasons", row.reason) : null })),
    );
    return { rows, nextCursor: page.nextCursor };
  });
}

export async function previewImportUndoAction(runId: string) {
  return run(async (who) => {
    const preview = await service.previewImportUndo(who, runId);
    const keptBecause = await Promise.all(
      Object.entries(preview.reasons)
        .sort(([, a], [, b]) => b - a)
        .map(async ([code, count]) => ({ code, count, message: await message("undoReasons", code) })),
    );
    return { preview: { ...preview, keptBecause } };
  });
}

export async function undoImportRunAction(runId: string) {
  return run(async (who) => {
    await service.undoImportRun(who, runId);
    kick(runId);
    return {};
  });
}
