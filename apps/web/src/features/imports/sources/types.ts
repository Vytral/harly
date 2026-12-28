import "server-only";

import type { ImportMissing } from "../types";
import type { ProviderHttp } from "./http";

export type ImportRow = { rowNumber: number; values: Record<string, string> };

export type SourcePerson = {
  /** The record at the source; one per application where the source lists applications. */
  externalId: string;
  /** The person behind it, so two applications of one person stay one profile. */
  personId: string;
  /** Null when it lacks a name or an email. */
  values: Record<string, string> | null;
};

export type SourcePage = {
  /** Complete records, or bare ids when `detail` reads each one. */
  people?: SourcePerson[];
  ids?: string[];
  next: string | null;
  unreadable: number;
  /** Content the credential may not read; the import goes on without it. */
  missing?: ImportMissing[];
};

export type ResumeRef = { url: string; fileName: string; headers?: Record<string, string> };

export type Credentials = Record<string, string>;

export type SourceAdapter = {
  label: string;
  /** Requests per 10 seconds. */
  rate: number;
  /** Validates what the person typed; throws a `ProviderError` with their message. */
  credentials(input: Credentials): Credentials;
  list(credentials: Credentials, cursor: string | null, http: ProviderHttp): Promise<SourcePage>;
  detail?(credentials: Credentials, id: string, http: ProviderHttp): Promise<SourcePerson>;
  resume?(credentials: Credentials, externalId: string, http: ProviderHttp): Promise<ResumeRef | null>;
};
