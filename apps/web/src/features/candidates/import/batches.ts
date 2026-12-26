/** Feeds an ATS export to the row importer and keeps count of what was saved. */

export const IMPORT_BATCH_SIZE = 500;

export type ImportRow = { rowNumber: number; values: Record<string, string> };

export type ImportCounts = {
  imported: number;
  alreadyInPipeline: number;
  errors: { row: number; email: string; reason: string }[];
};

export type ImportCandidatesResult =
  | (ImportCounts & { success: true })
  | { success: false; error: string };

/** What a stopped import had done before the batch that failed. */
export type PartialImport = ImportCounts & {
  notProcessed: number;
  skipped?: number;
};

export type AtsImportResult =
  | (ImportCounts & { success: true; skipped?: number })
  | { success: false; error: string; partial?: PartialImport };

/**
 * Batches are saved as they go, so a failure after the first one reports the
 * totals so far. Running the import again picks up the rest: rows already
 * saved come back as `alreadyInPipeline`.
 */
export async function importInBatches(
  { rows, skipped }: { rows: ImportRow[]; skipped?: number },
  importBatch: (rows: ImportRow[]) => Promise<ImportCandidatesResult>,
  thrownMessage: (error: unknown) => string,
): Promise<AtsImportResult> {
  const totals: ImportCounts = { imported: 0, alreadyInPipeline: 0, errors: [] };
  for (let start = 0; start < rows.length; start += IMPORT_BATCH_SIZE) {
    let result: ImportCandidatesResult;
    try {
      result = await importBatch(rows.slice(start, start + IMPORT_BATCH_SIZE));
    } catch (error) {
      result = { success: false, error: thrownMessage(error) };
    }
    if (!result.success) {
      if (start === 0) return result;
      return {
        ...result,
        partial: { ...totals, skipped, notProcessed: rows.length - start },
      };
    }
    totals.imported += result.imported;
    totals.alreadyInPipeline += result.alreadyInPipeline;
    totals.errors.push(...result.errors);
  }
  return { success: true, ...totals, skipped };
}
