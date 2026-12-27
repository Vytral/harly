import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import type { db } from "@harly/db";

import type { PersistedDomainEvent } from "@/server/events/emit";

/**
 * The candidate lifecycle registry. Each domain declares, in its own file,
 * what merge, anonymization, erasure and export do with its tables. A test
 * fails for any table of the schema that names a candidate, an application or a
 * candidate address and is not declared here.
 */

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Executor = typeof db | Tx;
export type CandidateRef = { candidateId: string; workspaceId: string };

export const LIFECYCLE_PROCESSES = ["merge", "anonymize", "erase", "export"] as const;
export type LifecycleProcess = (typeof LIFECYCLE_PROCESSES)[number];

export type Treatment =
  /** A hook of this domain (or the process itself, for `candidates`) does it. */
  | "handled"
  /** The database does it, through this foreign key constraint. */
  | { cascade: string }
  /** Deliberately left in place as evidence, for the reason given. */
  | { evidence: string }
  | { excluded: string };

export type TableTreatments = Record<LifecycleProcess, Treatment>;

export const handled = "handled" as const;
export const cascade = (foreignKey: string) => ({ cascade: foreignKey });
export const keptAsEvidence = (reason: string) => ({ evidence: reason });
export const excluded = (reason: string) => ({ excluded: reason });
export const excludedFromAll = (reason: string): TableTreatments => ({
  merge: excluded(reason),
  anonymize: excluded(reason),
  erase: excluded(reason),
  export: excluded(reason),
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

/** Stored rows with no subject column, found by reading them. */
export type PayloadSource = {
  name: string;
  table: { id: AnyPgColumn; workspaceId: AnyPgColumn; updatedAt: AnyPgColumn };
  columns: readonly AnyPgColumn[];
  /** Also match the candidate's addresses, as quoted JSON strings. */
  addresses?: boolean;
};

/** The rows of each payload source that refer to one candidate. */
export type PayloadMatches = { searchedAt: Date; rows: Record<string, string[]> };

/** Ids of the team's records about a candidate. */
export type TeamRecords = {
  interviewIds: string[];
  offerIds: string[];
  tasks: { id: string; title: string }[];
  all: string[];
};

/**
 * Runs inside the anonymization (or erasure) transaction, before anything is
 * changed: every field was read while the data was still there.
 */
export type RemovalContext = CandidateRef & {
  tx: Tx;
  applicationIds: string[];
  /** Addresses that are this candidate's alone, lowercased. */
  addresses: string[];
  /** Documents associated with the candidate or their applications, and ones already deleted. */
  documentIds: string[];
  records: TeamRecords;
  /** Every id a stored copy may use for this candidate. */
  relatedIds: string[];
  /** Condition for the rows of a payload source that are still about them. */
  mentions: (source: PayloadSource) => SQL;
};

export type EraseContext = RemovalContext & {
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
  applicationIds: string[];
  /**
   * Applications whose rejection the candidate has not been told about: nothing
   * a section returns may differ from what an active application would show.
   */
  heldApplicationIds: ReadonlySet<string>;
  /** The applications as the candidate sees them. */
  applications: { id: string }[];
};

export type CandidateLifecycle = {
  domain: string;
  /** Keyed by the table's name in the database. */
  tables: Record<string, TableTreatments>;
  payloads?: readonly PayloadSource[];
  merge?: (context: MergeContext) => Promise<void>;
  /** Deletes done once, when the candidate is first anonymized. */
  purge?: (context: RemovalContext) => Promise<void>;
  /** Idempotent: runs again when an older anonymization is completed. */
  anonymize?: (context: RemovalContext) => Promise<void>;
  /**
   * The extended group of anonymization (tags, tasks, notes on offers and
   * requests, pool and referral reasons, signature image, assistant chats, and
   * the automation, AI and API copies). Also idempotent.
   */
  anonymizeExtended?: (context: RemovalContext) => Promise<void>;
  erase?: (context: EraseContext) => Promise<void>;
  /** Top level sections of the candidate's data export. */
  export?: (context: ExportContext) => Promise<Record<string, unknown>>;
  storageKeys?: {
    /** Originals, removed when the candidate is first anonymized. */
    purge?: (context: StorageContext) => Promise<string[]>;
    /** Copies; delete them before the rows, or nothing references them. */
    anonymize?: (context: StorageContext) => Promise<string[]>;
    anonymizeExtended?: (context: StorageContext) => Promise<string[]>;
    erase?: (context: StorageContext) => Promise<EraseKeys>;
  };
};
