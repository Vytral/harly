"use server";

import { z } from "zod";

import { getAccessExportEntries } from "./service";

const input = z.object({
  candidateId: z.string().uuid(),
  section: z.string().max(60),
  page: z.number().int().min(0),
});

export async function accessExportEntriesAction(raw: z.input<typeof input>) {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { ok: false as const };
  return getAccessExportEntries(parsed.data.candidateId, parsed.data.section, parsed.data.page);
}
