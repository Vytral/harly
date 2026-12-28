import type { VersionSide } from "./types";

/** `draft`, `published` or a version number, as a query parameter carries it. */
export const parseSide = (value: string): VersionSide =>
  value === "draft" || value === "published" ? value : Number(value);
