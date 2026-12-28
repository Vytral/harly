"use server";

import { z } from "zod";

import { listJobsPage } from "./list";
import { parseJobFilter } from "./list-filter";

const schema = z.object({
  search: z.string().max(1000),
  cursor: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

/** The next jobs for the filter in `search`. */
export async function loadJobsPageAction(input: z.input<typeof schema>) {
  const { search, ...options } = schema.parse(input);
  return listJobsPage(parseJobFilter(new URLSearchParams(search)), options);
}
