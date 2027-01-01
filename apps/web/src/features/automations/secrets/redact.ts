import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { db, workspaceSecrets } from "@harly/db";

import { decryptSecret } from "@/lib/crypto";

import { secretNamesInInput } from "./references";

export const REDACTED = "[secret]";
/** A shorter tail than this says nothing about a secret. */
const MIN_CUT_PREFIX = 4;

async function loadValues(database: typeof db, workspaceId: string, names: string[]) {
  const rows = await database
    .select({
      ciphertext: workspaceSecrets.secretCiphertext,
      iv: workspaceSecrets.secretIv,
      tag: workspaceSecrets.secretTag,
    })
    .from(workspaceSecrets)
    .where(
      and(
        eq(workspaceSecrets.workspaceId, workspaceId),
        inArray(workspaceSecrets.name, names),
      ),
    );
  return rows.flatMap((row) => {
    try {
      return [decryptSecret(row)];
    } catch {
      // Unreadable values cannot have been sent either.
      return [];
    }
  });
}

/** Remove every value, and a value cut off at the end of a truncated text. */
export function scrubText(text: string, values: string[]): string {
  let out = text;
  for (const value of values) {
    for (const form of [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]) {
      out = out.split(form).join(REDACTED);
    }
  }
  for (const value of values) {
    for (let size = value.length - 1; size >= MIN_CUT_PREFIX; size -= 1) {
      if (out.endsWith(value.slice(0, size))) {
        out = out.slice(0, -size) + REDACTED;
        break;
      }
    }
  }
  return out;
}

function scrub<T>(subject: T, values: string[]): T {
  if (typeof subject === "string") return scrubText(subject, values) as T;
  if (Array.isArray(subject)) return subject.map((item) => scrub(item, values)) as T;
  if (subject && Object.getPrototypeOf(subject) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(subject).map(([key, item]) => [key, scrub(item, values)]),
    ) as T;
  }
  return subject;
}

/**
 * Run an action and strip the secrets it sent from what it reports back: a
 * receiver that echoes the request would otherwise write them into run history.
 * Values are read before and after, so a replacement during the call is covered.
 */
export async function withSecretRedaction<T>(
  database: typeof db,
  workspaceId: string,
  actionInput: unknown,
  run: () => Promise<T>,
): Promise<T> {
  const names = [...secretNamesInInput(actionInput)];
  if (names.length === 0) return run();
  const before = await loadValues(database, workspaceId, names);
  const result = await run();
  // Failing here would report a sent request as not sent and repeat it.
  const after = await loadValues(database, workspaceId, names).catch(() => []);
  const values = [...new Set([...before, ...after])]
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length);
  return values.length > 0 ? scrub(result, values) : result;
}
