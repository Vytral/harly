import type { CandidateSort } from "./candidate-filter";

/**
 * Where a page ended: the sort value(s) and id of its last row. `since` is when
 * the first page was read, so rows touched afterwards can be fetched again.
 */
export type ListCursor = {
  sort: CandidateSort;
  key: (string | null)[];
  id: string;
  since: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|\+00)$/;

export function encodeCursor(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export class InvalidCursorError extends Error {
  constructor() {
    super("Invalid list cursor");
  }
}

/** Throws unless the cursor is well formed and belongs to `sort`. */
export function decodeCursor(raw: string, sort: CandidateSort): ListCursor {
  let value: Partial<ListCursor>;
  try {
    value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<ListCursor>;
  } catch {
    throw new InvalidCursorError();
  }
  const { key, id, since } = value ?? {};
  const keyOk =
    Array.isArray(key) &&
    (sort === "name"
      ? key.length === 2 && key.every((part) => typeof part === "string")
      : key.length === 1 &&
        (key[0] === null ? sort === "oldest" : typeof key[0] === "string" && TIMESTAMP.test(key[0])));
  if (value?.sort !== sort || !keyOk || typeof id !== "string" || !UUID.test(id) || typeof since !== "string" || !TIMESTAMP.test(since)) {
    throw new InvalidCursorError();
  }
  return { sort, key: key!, id, since };
}
