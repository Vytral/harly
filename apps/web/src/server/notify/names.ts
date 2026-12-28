import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { candidates, db, workspaceSettings } from "@harly/db";

import { maskNotice, type MaskedPerson } from "@/features/notifications/mask";

/**
 * "Review without names" for what is posted outside Harly: chat channels, the
 * Outlook notice and the Zoom post all pass their event through here. The same
 * words are taken out as from stored notices (features/notifications/mask.ts).
 */

const HIDDEN = "[candidate]";
/** Dropped wherever they appear: they only ever hold a candidate's name or contact. */
const NAME_KEYS = new Set(["candidateName", "candidateEmail", "candidatePhone"]);

type Data = Record<string, unknown>;

const isObject = (value: unknown): value is Data =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The candidates an event speaks of, by id and by what it says about them. */
function mentioned(value: unknown, ids: Set<string>, people: MaskedPerson[], key = "") {
  if (Array.isArray(value)) {
    for (const item of value) mentioned(item, ids, people, key);
    return;
  }
  if (!isObject(value)) return;
  if (typeof value.candidateId === "string") ids.add(value.candidateId);
  if (key === "candidate" && typeof value.id === "string") ids.add(value.id);
  const name = text(key === "candidate" ? value.name : value.candidateName);
  const [firstName = "", ...rest] = name.trim().split(/\s+/);
  const person = {
    firstName: (key === "candidate" && text(value.firstName)) || firstName,
    lastName: (key === "candidate" && text(value.lastName)) || rest.join(" "),
    email: text(key === "candidate" ? value.email : value.candidateEmail) || null,
    phone: text(key === "candidate" ? value.phone : value.candidatePhone) || null,
  };
  if (person.firstName || person.lastName || person.email || person.phone) people.push(person);
  for (const [childKey, child] of Object.entries(value)) mentioned(child, ids, people, childKey);
}

function hide(value: unknown, scrub: (text: string) => string, key = ""): unknown {
  if (typeof value === "string") return scrub(value);
  if (Array.isArray(value)) return value.map((item) => hide(item, scrub, key));
  if (!isObject(value)) return value;
  // A candidate is only ever a link into Harly.
  if (key === "candidate") return { id: value.id };
  return Object.fromEntries(
    Object.entries(value)
      // Interview and task titles are free text that often names the person, by any name.
      .filter(([childKey]) => !NAME_KEYS.has(childKey) && childKey !== "task" && !(key === "interview" && childKey === "title"))
      .map(([childKey, child]) => [childKey, hide(child, scrub, childKey)]),
  );
}

/**
 * The event as it may be posted: unchanged unless the workspace reviews without
 * names. A failed read throws, so nothing is posted with names by mistake.
 */
export async function withoutCandidateNames(
  workspaceId: string,
  data: Data,
  database: typeof db = db,
): Promise<Data> {
  const [settings] = await database
    .select({ masked: workspaceSettings.aiResumeAnonymization })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  if (!settings?.masked) return data;

  const ids = new Set<string>();
  const people: MaskedPerson[] = [];
  mentioned(data, ids, people);
  if (ids.size > 0) {
    const rows = await database
      .select({ firstName: candidates.firstName, lastName: candidates.lastName, email: candidates.email, phone: candidates.phone })
      .from(candidates)
      .where(and(eq(candidates.workspaceId, workspaceId), inArray(candidates.id, [...ids])))
      .limit(ids.size);
    people.push(...rows);
  }
  const scrub = (value: string) =>
    maskNotice({ title: value, body: null, metadata: null }, people, HIDDEN, true).title;
  return hide(data, scrub) as Data;
}
