import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { applications, candidates, db } from "@harly/db";

import type { FilterDatabase } from "./filters";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Json = Record<string, unknown>;

function collect(value: unknown, key: string, found: { candidates: Set<string>; applications: Set<string> }) {
  if (Array.isArray(value)) {
    for (const item of value) collect(item, key, found);
  } else if (value && typeof value === "object") {
    for (const [name, child] of Object.entries(value as Json)) {
      // An inbound webhook's body is whatever its sender posted.
      if (name !== "payload") collect(child, name === "id" ? `${key}.id` : name, found);
    }
  } else if (typeof value === "string" && UUID.test(value)) {
    if (/^(candidateId|mergedCandidateId|candidate\.id)$/.test(key)) found.candidates.add(value);
    if (/^(applicationId|application\.id)$/.test(key)) found.applications.add(value);
  }
}

/**
 * Whether a stored envelope names someone who has since been erased or
 * anonymised, so it must not be sent again. Erasure deletes these rows itself;
 * this covers a replay racing it.
 */
export async function namesAnErasedPerson(
  database: FilterDatabase,
  workspaceId: string,
  envelope: unknown,
): Promise<boolean> {
  const found = { candidates: new Set<string>(), applications: new Set<string>() };
  collect((envelope as Json | null)?.data, "data", found);
  const run = database as typeof db;
  if (found.applications.size > 0) {
    const rows = await run
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), inArray(applications.id, [...found.applications])));
    if (rows.length < found.applications.size) return true;
    for (const row of rows) found.candidates.add(row.candidateId);
  }
  if (found.candidates.size === 0) return false;
  const rows = await run
    .select({ anonymizedAt: candidates.anonymizedAt })
    .from(candidates)
    .where(and(eq(candidates.workspaceId, workspaceId), inArray(candidates.id, [...found.candidates])));
  return rows.length < found.candidates.size || rows.some((row) => row.anonymizedAt !== null);
}
