"use server";

import { z } from "zod";

import { loadTaskGroup } from "./paged";
import { TASK_GROUPS } from "./paged-shared";
import { parseTaskFilters } from "./url-filters";

const schema = z.object({
  search: z.string().max(4000),
  layout: z.enum(["list", "board"]),
  group: z.enum([...TASK_GROUPS.list, ...TASK_GROUPS.board] as [string, ...string[]]),
  cursor: z.string().max(400).optional(),
  today: z.iso.date(),
  limit: z.number().int().min(1).max(500).optional(),
});

/** More rows of one group of the list or board filtered by `search`. */
export async function loadTaskGroupAction(input: z.input<typeof schema>) {
  const { search, ...options } = schema.parse(input);
  return loadTaskGroup(parseTaskFilters(new URLSearchParams(search)), options);
}
