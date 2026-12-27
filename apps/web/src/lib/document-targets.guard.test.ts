import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  DOCUMENT_TARGET_TYPES,
  OFFER_DOCUMENT_TARGET_TYPES,
  type DocumentTargetType,
} from "@harly/db/document-targets";

/**
 * Whose a document is, by what it is filed under. A new association type does
 * not compile until it is decided here:
 * - `nobody`: belongs to the workspace or a job, never erased with a person.
 * - `person`: the candidate's, through their record or an application.
 * - `offer`: the candidate's through their offer, unless it is also filed
 *   elsewhere. Retention, permanent deletion and legal holds take all of these
 *   from `OFFER_DOCUMENT_TARGET_TYPES`.
 *
 * Role scope is decided separately and on purpose: only `offer` itself makes a
 * document visible to a role limited to some jobs. Offer letters stay visible
 * only to whoever could already open them.
 */
const DECIDED: Record<DocumentTargetType, "nobody" | "person" | "offer"> = {
  workspace: "nobody",
  job: "nobody",
  candidate: "person",
  application: "person",
  offer: "offer",
  offer_letter: "offer",
  offer_letter_superseded: "offer",
};

const SRC = path.resolve(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe("document association types", () => {
  it("has a decision for every type, and lists every offer type as one", () => {
    expect(Object.keys(DECIDED).sort()).toEqual([...DOCUMENT_TARGET_TYPES].sort());
    expect(Object.entries(DECIDED).filter(([, whose]) => whose === "offer").map(([type]) => type).sort()).toEqual(
      [...OFFER_DOCUMENT_TARGET_TYPES].sort(),
    );
  });

  // The column type covers what the query builder writes; raw SQL and string
  // constants are only text.
  it("is not sidestepped by a type written out in SQL or as a constant", () => {
    const unknown: string[] = [];
    for (const file of sources(SRC)) {
      const source = readFileSync(file, "utf8");
      if (!/documentAssociations|document_associations/.test(source)) continue;
      const written = [
        ...source.matchAll(/target_type"?\s*(?:=|<>|!=)\s*'([a-z_]+)'/g),
        ...source.matchAll(/TARGET_TYPE\s*=\s*"([a-z_]+)"/g),
        ...source.matchAll(/"(offer_letter[a-z_]*)"/g),
      ].map((match) => match[1]!);
      for (const type of written) {
        if (!(DOCUMENT_TARGET_TYPES as readonly string[]).includes(type) || type.startsWith("offer_letter")) {
          unknown.push(`${path.relative(SRC, file)}: ${type}`);
        }
      }
    }
    expect(unknown).toEqual([]);
  });
});
