/** The records of one workspace that settings point at. Client-safe types. */
import type { Resource } from "./rules";

export type Entry = {
  /** Record id; for stage names the name, for secrets the name, for reasons the code. */
  id: string;
  label: string;
  /** Stage kind, or a member's role. */
  kind?: string | null;
  job?: string;
  /** What a setting copies from the record besides its id. */
  snapshot?: { id: string; name: string; title: string; body: string; format: "plain_text" | "rich_text" };
  checksum?: string;
};

export type Directory = Record<Resource, Entry[]>;
