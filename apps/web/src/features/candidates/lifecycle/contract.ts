import type { db } from "@harly/db";

import type { PersistedDomainEvent } from "@/server/events/emit";

import type { ChatPerson } from "../retention-chats";
import type { PayloadMatches, teamRecordIds } from "../retention-team-text";

/**
 * The candidate lifecycle registry. Each domain declares, in its own file,
 * what merge, anonymization, erasure and export do with its tables. A test
 * fails for any table of the schema that names a candidate, an application or a
 * candidate address and is not declared here.
 */

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Executor = typeof db | Tx;
export type CandidateRef = { candidateId: string; workspaceId: string };

/**
 * `export` is the candidate's own download from the portal; `accessExport` is
 * the reviewed export a member builds for a formal access request. Its excluded
 * reasons are for what the person is not owed or the team never sees: secrets,
 * sign-in data, work queues, derived data.
 */
export const LIFECYCLE_PROCESSES = ["merge", "anonymize", "erase", "export", "accessExport"] as const;
export type LifecycleProcess = (typeof LIFECYCLE_PROCESSES)[number];

export type Treatment =
  /** A hook of this domain (or the process itself, for `candidates`) does it. */
  | "handled"
  /** The retention modules do it: `retention.ts` and those it calls. */
  | "retention"
  /** The database does it, through this foreign key constraint. */
  | { cascade: string }
  /** Deliberately left in place as evidence, for the reason given. */
  | { evidence: string }
  | { excluded: string };

export type TableTreatments = Record<LifecycleProcess, Treatment>;

export const handled = "handled" as const;
export const byRetention = "retention" as const;
export const cascade = (foreignKey: string) => ({ cascade: foreignKey });
export const keptAsEvidence = (reason: string) => ({ evidence: reason });
export const excluded = (reason: string) => ({ excluded: reason });
export const excludedFromAll = (reason: string): TableTreatments => ({
  merge: excluded(reason),
  anonymize: excluded(reason),
  erase: excluded(reason),
  export: excluded(reason),
  accessExport: excluded(reason),
});

/** Runs inside the merge transaction, both candidates locked. */
export type MergeContext = {
  tx: Tx;
  workspaceId: string;
  survivorId: string;
  duplicateId: string;
  /** Before the duplicate's identity is wiped. */
  duplicateEmail: string;
  /** Read before anything moves. */
  survivorApplicationIds: string[];
  duplicateApplicationIds: string[];
  now: Date;
  /** Added to the audit entry of the merge, which outlives both records. */
  audit: Record<string, unknown>;
  /** Who merges. */
  actorId: string;
  /** Domain events persisted in the transaction, published after it commits. */
  events: PersistedDomainEvent[];
};

/**
 * What anonymization and erasure read before changing anything, while the data
 * was still there.
 */
export type RemovalContext = CandidateRef & {
  tx: Tx;
  applicationIds: string[];
  /** Addresses that are this candidate's alone, lowercased. */
  addresses: string[];
  /** Every id a stored copy may use for this candidate. */
  relatedIds: string[];
  /** Who they are, while it could still be read: what free text is searched for. */
  person: ChatPerson;
};

export type EraseContext = RemovalContext & {
  records: Awaited<ReturnType<typeof teamRecordIds>>;
  /** Documents associated with the candidate or their applications, and ones already deleted. */
  documentIds: string[];
  /** Stored payloads with no subject column, found before the transaction. */
  payloads: PayloadMatches;
  /** Records merged into this one, now empty stubs. */
  mergedIds: string[];
  processedBy: string;
  now: Date;
};

export type StorageContext = CandidateRef & {
  executor: Executor;
  applicationIds: string[];
  addresses: string[];
};

export type EraseKeys = {
  /** Keys or file URLs; only those inside the workspace are deleted. */
  keys: (string | null)[];
  /** Counters kept on the deletion job. */
  stats?: Record<string, number>;
};

export type ExportContext = CandidateRef & {
  email: string;
  addresses: string[];
  /** Those whose mail may be handed over (`candidateMailAddresses`). */
  mailAddresses: ReadonlySet<string>;
  applicationIds: string[];
  /**
   * Applications whose rejection the candidate has not been told about: nothing
   * a section returns may differ from what an active application would show.
   */
  heldApplicationIds: ReadonlySet<string>;
  /** The applications as the candidate sees them. */
  applications: { id: string }[];
};

/** Why a reviewer should look twice. Shown in the review, never written to the export. */
export type AccessFlag = "held_rejection" | "private_criteria" | "other_people" | "may_name_others" | "internal_mail";

export type AccessRef = { id: string; flags: AccessFlag[] };

export type AccessEntry = { id: string; fields: Record<string, unknown> };

export type AccessFile = {
  entryId: string;
  storageKey: string;
  name: string;
  /** Bytes, when the row knows it. */
  size: number | null;
};

export type AccessSection = {
  key: string;
  /** The tables this section reads. */
  tables: string[];
  list: () => Promise<AccessRef[]>;
  /** Only ids that `list` returned; callers ask for a batch at a time. */
  load: (ids: readonly string[]) => Promise<AccessEntry[]>;
  files?: () => Promise<AccessFile[]>;
};

export type AccessContext = CandidateRef & {
  email: string;
  addresses: string[];
  applicationIds: string[];
  /** Records merged into this one, now empty stubs. */
  mergedIds: string[];
  /** Rejections the candidate has not been told about. */
  heldApplicationIds: ReadonlySet<string>;
  /** Criteria versions with private criteria or private guidance. */
  privateRubricIds: ReadonlySet<string>;
};

export type CandidateLifecycle = {
  domain: string;
  /** Keyed by the table's name in the database. */
  tables: Record<string, TableTreatments>;
  merge?: (context: MergeContext) => Promise<void>;
  /** Idempotent: runs again when an anonymization is gone over once more. */
  anonymize?: (context: RemovalContext) => Promise<void>;
  erase?: (context: EraseContext) => Promise<void>;
  /** Top level sections of the candidate's data export. */
  export?: (context: ExportContext) => Promise<Record<string, unknown>>;
  /** Sections of the authorized access export. */
  accessExport?: (context: AccessContext) => AccessSection[];
  storageKeys?: {
    /** Files only these rows point at; anonymization deletes them. */
    anonymize?: (context: StorageContext) => Promise<string[]>;
    erase?: (context: StorageContext) => Promise<EraseKeys>;
  };
};
