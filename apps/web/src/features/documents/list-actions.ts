"use server";

import { z } from "zod";

import { listDocumentsPage, searchDocumentTargets } from "./list";
import { parseDocumentFilter } from "./list-filter";

const pageSchema = z.object({
  search: z.string().max(1000),
  cursor: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

/** The next documents for the filter in `search`. */
export async function loadDocumentsPageAction(input: z.input<typeof pageSchema>) {
  const { search, ...options } = pageSchema.parse(input);
  return listDocumentsPage(parseDocumentFilter(new URLSearchParams(search)), options);
}

const targetSchema = z.object({ query: z.string().max(100), type: z.enum(["candidate", "job"]).optional() });

export async function searchDocumentTargetsAction(input: z.input<typeof targetSchema>) {
  const { query, type } = targetSchema.parse(input);
  return searchDocumentTargets(query, type);
}
