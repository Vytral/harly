/** Client-safe. */
import type { ImportRunStatus } from "@harly/db";

export type { ImportRunStatus };

export const IMPORT_SOURCES = ["csv", "greenhouse", "workable", "ashby", "lever", "join"] as const;
export type ImportSourceKey = (typeof IMPORT_SOURCES)[number];

/** Sources whose API hands out resume files. */
export const RESUME_SOURCES: readonly ImportSourceKey[] = ["ashby", "greenhouse", "lever", "workable"];

export const IMPORT_MISSING = ["attachments", "employments", "educations", "educationNames"] as const;
export type ImportMissing = (typeof IMPORT_MISSING)[number];

export const IMPORT_MAX_PEOPLE = 50_000;
export const IMPORT_MAX_ROWS_PER_CALL = 500;
export const UNDO_WINDOW_DAYS = 30;
export const IMPORT_HISTORY_PAGE = 20;

export const TERMINAL_STATUSES: readonly ImportRunStatus[] = ["completed", "completed_with_errors", "failed", "cancelled", "undone"];
export const WORKING_STATUSES: readonly ImportRunStatus[] = ["fetching", "committing", "files", "undoing"];

export type ImportPhase = "fetching" | "committing" | "files";

export type ImportCounts = {
  found: number;
  pending: number;
  created: number;
  linked: number;
  skipped: number;
  /** Of the skipped ones, how many already had this application. */
  alreadyInPipeline: number;
  failed: number;
  /** Records without a name or an email. */
  unreadable: number;
  filesPending: number;
  filesAdded: number;
  filesFailed: number;
  removed: number;
  kept: number;
  /** Failed records and files that another attempt could still get in. */
  retryable: number;
};

export type ImportRunView = {
  id: string;
  source: ImportSourceKey;
  status: ImportRunStatus;
  phase: ImportPhase | null;
  jobId: string;
  jobTitle: string | null;
  createdById: string | null;
  createdByName: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  undoneAt: string | null;
  counts: ImportCounts;
  errorCode: string | null;
  /** `errorCode` in the reader's language. */
  errorMessage: string | null;
  /** What the source did not let the credential read. */
  missing: ImportMissing[];
  hasCredentials: boolean;
  credentialsExpireAt: string | null;
  nextRunAt: string | null;
  options: { triggerAutomations: boolean; includeResumes: boolean; autoStart: boolean };
  can: { start: boolean; pause: boolean; resume: boolean; cancel: boolean; retry: boolean; forgetCredentials: boolean; undo: boolean };
};

export type ImportOutcome = "pending" | "created" | "linked" | "skipped" | "failed" | "removed";
export type ImportItemFilter = "all" | "failed" | "skipped" | "problems" | "kept" | "created" | "linked";

export type ImportItemView = {
  id: string;
  row: number | null;
  email: string | null;
  outcome: ImportOutcome;
  reason: string | null;
  reasonMessage: string | null;
  candidateId: string | null;
  undo: { action: "delete" | "unlink" | "keep"; reason: string | null; reasonMessage: string | null } | null;
};

export type ImportPreview = {
  total: number;
  newPeople: number;
  existingPeople: number;
  alreadyInJob: number;
  trashed: number;
  invalid: number;
  unreadable: number;
  /** Rows whose address an earlier row already has: one application is made. */
  repeated: number;
};

/** What committing would do with one staged record. Exactly one applies. */
export type ImportPreviewKind =
  | "new"
  | "existing"
  | "already_in_job"
  | "trashed"
  | "anonymized"
  | "repeated"
  | "invalid"
  | "unreadable"
  | "unavailable";

export type ImportPreviewFilter = "all" | "add" | "leftOut" | ImportPreviewKind;

export type ImportPreviewRow = {
  row: number;
  /** As the file or the source has it. */
  name: string | null;
  email: string | null;
  kind: ImportPreviewKind;
  /** Why the record is invalid or unavailable. */
  reason: string | null;
  reasonMessage: string | null;
  /** The profile that will be linked has another name; it is not changed. */
  nameDiffers: boolean;
};

export type ImportUndoPreview = { delete: number; unlink: number; keep: number; reasons: Record<string, number> };

/** The same, with each reason in the reader's language. */
export type ImportUndoReview = ImportUndoPreview & { keptBecause: { code: string; message: string; count: number }[] };
