"use server";

import { z } from "zod";

import { listPoolPage } from "./data";
import { parsePoolFilter } from "./url-filters";

const schema = z.object({
  search: z.string().max(4000),
  cursor: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

/** The next rows of the pool for the filter in `search`. */
export async function loadPoolPageAction(input: z.input<typeof schema>) {
  const { search, ...options } = schema.parse(input);
  return listPoolPage(parsePoolFilter(new URLSearchParams(search)), options);
}
