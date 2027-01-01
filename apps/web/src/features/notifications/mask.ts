/**
 * "Review without names" for stored notices: the text was written with the
 * candidate's name in it, so it is taken out each time it is read. The digest
 * email already does the same (features/comms/digest-content.ts).
 */

export type MaskedPerson = {
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
};

type Row = { title: string; body: string | null; metadata: unknown };

/** Catalog values that are always a candidate's name. */
const NAME_VALUES = new Set(["candidate", "candidateName", "names"]);
/** Entries whose `name` or `recipient` value is one too. */
export const NAME_KEYS: ReadonlySet<string> = new Set([
  "candidateResponseOverdue",
  "candidateWithdrew",
  "candidateWithdrewPendingRejection",
  "candidateResumeUpdated",
  "candidateAskedForTime",
  "candidateAskedAboutOffer",
  "candidateWantsToAccept",
]);
/** A lone first or last name shorter than this matches too much ordinary text. */
const MIN_PART = 3;

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (pattern: string, flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, `gu${flags}`);

/** Addresses first (they contain names), whole names next, single names last. */
function patterns(people: readonly MaskedPerson[]): RegExp[] {
  const contacts = people.flatMap((person) =>
    [person.email, person.phone].flatMap((value) =>
      value?.trim() ? [new RegExp(escape(value.trim()), "giu")] : [],
    ),
  );
  const full = people.flatMap((person) => {
    const parts = `${person.firstName} ${person.lastName}`.trim().split(/\s+/).map(escape);
    // "jane-doe-cv.pdf" names her as much as "Jane Doe" does.
    return parts.length > 1 ? [word(parts.join("[\\s._-]+"), "i")] : [];
  });
  const single = people.flatMap((person) =>
    [person.firstName, person.lastName].flatMap((value) => {
      const part = value.trim();
      // As written: a candidate called Will does not blank every "will".
      return part.length >= MIN_PART ? [word(escape(part), "")] : [];
    }),
  );
  return [...contacts, ...full, ...single];
}

/**
 * The notice with every mention of `people` replaced by `hidden`. `aboutCandidate`
 * says the row concerns a candidate, so an address it quotes is theirs.
 */
export function maskNotice<T extends Row>(
  row: T,
  people: readonly MaskedPerson[],
  hidden: string,
  aboutCandidate: boolean,
): T {
  const found = patterns(people);
  const scrub = (text: string) => found.reduce((out, pattern) => out.replace(pattern, () => hidden), text);
  const metadata = row.metadata as { copy?: { key?: string; values?: Record<string, unknown> } } | null;
  const copy = metadata?.copy;
  const values =
    copy?.values &&
    Object.fromEntries(
      Object.entries(copy.values).map(([name, value]) => {
        if (NAME_VALUES.has(name)) return [name, hidden];
        if (name === "name" && NAME_KEYS.has(copy.key ?? "")) return [name, hidden];
        if (name === "recipient" && aboutCandidate) return [name, hidden];
        return [name, typeof value === "string" ? scrub(value) : value];
      }),
    );
  return {
    ...row,
    title: scrub(row.title),
    body: row.body === null ? null : scrub(row.body),
    metadata: copy ? { ...metadata, copy: { ...copy, values } } : row.metadata,
  };
}

/** The same replacement in any other text written with their names in it. */
export function maskText(text: string, people: readonly MaskedPerson[], hidden: string): string {
  return patterns(people).reduce((out, pattern) => out.replace(pattern, () => hidden), text);
}
