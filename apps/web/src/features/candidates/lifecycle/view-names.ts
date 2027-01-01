import { foldName } from "../anonymize";

/** What takes the place of a name or an address inside a view's name. */
export const REDACTED_IN_NAME = "Redacted";

/**
 * Words that are a name and also ordinary words: a name made only of these
 * counts when it is written capitalised ("Will Hope", not "who will hope").
 */
const ORDINARY = new Set(["april", "art", "bill", "grace", "hope", "joy", "june", "mark", "may", "rich", "rose", "summer", "sunny", "will"]);

/** Between two words of one name. */
const GAP = /^[\s\-._,'’]+$/u;
/** Characters an address may continue with: "nada@x.test" is not "ada@x.test". */
const ADDRESS_CHAR = /[\p{L}\p{N}._%+-]/u;

type Person = { emails: readonly string[]; names: readonly { firstName?: string | null; lastName?: string | null }[] };
type Span = [start: number, end: number];

const words = (value: string | null | undefined) =>
  [...(value ?? "").matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((match) => foldName(match[0]));

/** The full names, in either order. One word alone is never enough. */
function sequences(person: Person): string[][] {
  return person.names.flatMap(({ firstName, lastName }) => {
    const first = words(firstName);
    const last = words(lastName);
    return first.length && last.length ? [[...first, ...last], [...last, ...first]] : [];
  });
}

function nameSpans(text: string, person: Person): Span[] {
  const tokens = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((match) => ({
    raw: match[0],
    folded: foldName(match[0]),
    start: match.index,
    end: match.index + match[0].length,
  }));
  return sequences(person).flatMap((name) =>
    tokens.flatMap((token, at): Span[] => {
      const run = tokens.slice(at, at + name.length);
      const matches =
        run.length === name.length &&
        run.every((part, i) => part.folded === name[i] && (i === 0 || GAP.test(text.slice(run[i - 1]!.end, part.start)))) &&
        (!name.every((word) => ORDINARY.has(word)) || run.every((part) => /^\p{Lu}/u.test(part.raw)));
      return matches ? [[token.start, run.at(-1)!.end]] : [];
    }),
  );
}

function addressSpans(text: string, person: Person): Span[] {
  const lower = text.toLowerCase();
  return person.emails.flatMap((email) => {
    const spans: Span[] = [];
    const needle = email.toLowerCase();
    for (let at = lower.indexOf(needle); needle && at >= 0; at = lower.indexOf(needle, at + 1)) {
      const before = lower[at - 1] ?? "";
      const after = lower.slice(at + needle.length);
      if (!ADDRESS_CHAR.test(before) && !/^[\p{L}\p{N}_-]|^\.[\p{L}\p{N}]/u.test(after)) spans.push([at, at + needle.length]);
    }
    return spans;
  });
}

/**
 * `name` with the person's full name and addresses taken out, or null when it
 * holds neither. A name cut off by the length limit is not recognised.
 */
export function withoutPersonInName(name: string, person: Person): string | null {
  const spans = [...addressSpans(name, person), ...nameSpans(name, person)].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  if (spans.length === 0) return null;
  let result = "";
  let from = 0;
  for (const [start, end] of spans) {
    if (start < from) continue;
    result += name.slice(from, start) + REDACTED_IN_NAME;
    from = end;
  }
  return result + name.slice(from);
}
