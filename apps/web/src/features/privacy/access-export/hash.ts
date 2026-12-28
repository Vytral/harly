import { createHash } from "node:crypto";

/** Entries read together, so memory does not grow with the candidate. */
export const ENTRY_BATCH = 200;

export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

/** Of a value's content, whatever order its keys were read in. */
export const hashOf = (value: unknown) =>
  sha256(
    JSON.stringify(value, (_, item: unknown) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
        : item,
    ) ?? "",
  );
