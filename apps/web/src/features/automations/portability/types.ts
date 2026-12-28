/** What the server sends the portability screens. Client-safe. */
import type { EditorLayout, WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import type { Resource } from "./rules";

/** Under the 1 MB a server action accepts, escaping included. */
export const MAX_FILE_BYTES = 750 * 1024;

export type ImportProblem =
  | "tooLarge"
  | "tooDeep"
  | "notJson"
  | "notAutomation"
  | "olderFormat"
  | "newerFormat"
  | "needsNewer"
  | "invalid"
  | "hiddenCharacters"
  | "foreignReference"
  | "unsafeUrl";

/** A record the file describes by meaning. */
export type FileRef = {
  ref: string;
  resource: Resource;
  label?: string;
  stageKind?: string;
  job?: string;
  role?: string;
  code?: string;
};

export type AutomationLimits = {
  maxRunsPerMinute: number;
  maxExternalActionsPerMinute: number;
  circuitBreakerThreshold: number;
  circuitBreakerCooldownSeconds: number;
};

export type AutomationFile = {
  format: "harly.automation";
  formatVersion: 1;
  harlyVersion: string;
  name: string;
  description?: string;
  graph: WorkflowGraphV2;
  layout?: EditorLayout;
  limits?: Partial<AutomationLimits>;
  requires: Array<{ kind: "trigger" | "action"; id: string; version: number }>;
  refs: FileRef[];
};

export type RefOption = { id: string; label: string; hint?: string; kind?: string };

export type PreviewRef = FileRef & {
  stepIds: string[];
  /** The only record that means exactly the same, or null. */
  certain: string | null;
  options: RefOption[];
};

export type ImportPreview = {
  name: string;
  description: string | null;
  steps: WorkflowNode[];
  refs: PreviewRef[];
  /** Steps that stay incomplete whatever is chosen. */
  incompleteStepIds: string[];
  /** Where HTTP steps send data. */
  destinations: string[];
  limits: Partial<AutomationLimits>;
};

/** Choice per `$ref`; null leaves it unfilled. */
export type Mapping = Record<string, string | null>;

export type ExportResult = {
  fileName: string;
  content: string;
  /** Step ids where something was left out of the file. */
  withheldStepIds: string[];
};

export type DiffValue =
  | { kind: "none" }
  | { kind: "value"; value: unknown }
  | { kind: "data"; path: string };

export type FieldChange = { key: string; before: DiffValue; after: DiffValue };

export type ChangedStep = { before: WorkflowNode; after: WorkflowNode; fields: FieldChange[] };

export type MovedStep = {
  step: WorkflowNode;
  before: Array<{ from: WorkflowNode; port: string }>;
  after: Array<{ from: WorkflowNode; port: string }>;
};

export type VersionDiff = {
  added: WorkflowNode[];
  removed: WorkflowNode[];
  changed: ChangedStep[];
  moved: MovedStep[];
  /** Only the position on the canvas differs. */
  layout: WorkflowNode[];
  settings: Array<{ key: "name" | "description" | keyof AutomationLimits; before: unknown; after: unknown }>;
  /** The viewer may not see some settings, so they were not compared. */
  withheld: boolean;
};

export type VersionSummary = {
  version: number;
  publishedAt: string | null;
  createdAt: string;
  live: boolean;
};

/** A side of a comparison: a version number, the draft, or what is live. */
export type VersionSide = number | "draft" | "published";
