import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { candidates, db } from "@harly/db";

import { INTERVIEW_AVAILABILITY_MAX_LENGTH, NOTICE_PERIOD_MAX_LENGTH } from "./availability-limits";
import type { PortalPrincipal } from "./messages";


const text = (max: number) =>
  z
    .string()
    .transform((value) => value.replaceAll("\u0000", "").trim())
    .pipe(z.string().max(max))
    .transform((value) => value || null);

/** What a candidate tells the hiring team. Never used for scoring. */
export const availabilitySchema = z.object({
  earliestStartDate: z
    .union([z.literal(""), z.iso.date().refine((value) => value >= "2000-01-01" && value <= "2100-12-31")])
    .transform((value) => value || null),
  noticePeriod: text(NOTICE_PERIOD_MAX_LENGTH),
  interviewAvailability: text(INTERVIEW_AVAILABILITY_MAX_LENGTH),
});

export type Availability = z.output<typeof availabilitySchema>;

const own = ({ workspaceId, candidateId }: PortalPrincipal) =>
  and(
    eq(candidates.id, candidateId),
    eq(candidates.workspaceId, workspaceId),
    isNull(candidates.deletedAt),
    isNull(candidates.anonymizedAt),
  );

export async function readAvailability(principal: PortalPrincipal): Promise<Availability | null> {
  const [row] = await db
    .select({
      earliestStartDate: candidates.earliestStartDate,
      noticePeriod: candidates.noticePeriod,
      interviewAvailability: candidates.interviewAvailability,
    })
    .from(candidates)
    .where(own(principal));
  return row ?? null;
}

export async function saveAvailability(principal: PortalPrincipal, values: Availability): Promise<boolean> {
  const rows = await db.update(candidates).set(values).where(own(principal)).returning({ id: candidates.id });
  return rows.length > 0;
}
