"use server";

import { getAccessExportEntries, getAccessExportFailure } from "./service";

/** The data function validates, authorizes and records; this only carries the call. */
export async function accessExportEntriesAction(input: {
  candidateId: string;
  section: string;
  page: number;
  digest: string;
}) {
  return getAccessExportEntries(String(input?.candidateId), String(input?.section), Number(input?.page), String(input?.digest));
}

export async function accessExportFailureAction(candidateId: string) {
  return getAccessExportFailure(String(candidateId));
}
