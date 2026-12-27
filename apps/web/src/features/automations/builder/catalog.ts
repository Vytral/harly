/**
 * Builder catalog — client-safe display metadata for the workflow engine's
 * trigger events, condition operators, field kinds, and action types.
 *
 * This is presentation layer only: the source of truth for *what is valid* is
 * `./schema` (Zod) and `./registry` (handlers). This module only describes how
 * each value *renders* in the builder — label, blurb, icon, and which config
 * fields an action editor shows.
 *
 * Kept client-safe (no server-only imports) so it can be imported by client
 * components. Triggers, actions and condition fields come from the generated
 * catalogue data (`../catalog/generated/client`); a reserved type has no handler
 * and `available: false` hides it in the picker.
 *
 * Every helper takes the `labels.automations` translator. Keys are prefixed
 * with `catalog.` here, so the same translator can serve every builder helper.
 */

import type { useTranslations } from "next-intl";

import {
  ChatCircleDotsIcon,
  CalendarBlankIcon,
  CheckCircleIcon,
  EnvelopeSimpleDuotoneIcon,
  GearSixIcon,
  KeyDuotoneIcon,
  LightningIcon,
  MagicWandDuotoneIcon,
  PaperPlaneDuotoneIcon,
  PencilIcon,
  TrashIcon,
  WebhooksDuotoneIcon,
} from "@/components/ui/icons/phosphor";

import type { ConfigFieldSpec, IconKey } from "../catalog/define";
import type { ClientAction } from "../catalog/dto";
import { CATALOG } from "../catalog/generated/client";
import type { ActionType, Operator, WorkflowEvent } from "../schema";

/** Translator for the `labels.automations` namespace. */
export type BuilderT = ReturnType<typeof useTranslations>;

/** Turns `application.created`, `move_stage` or `google_meet` into camelCase. */
export function camelCase(value: string): string {
  return value.replace(/[._-]([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

export type TriggerMeta = {
  event: WorkflowEvent;
  label: string;
  blurb: string;
  /** Short phrase used inside sentences, for example "a candidate applies". */
  phrase: string;
  /** lucide-style emoji-free glyph category, mapped to an icon in the picker */
  tone: "apply" | "stage" | "outcome" | "candidate" | "interview" | "job";
};

export function triggerMeta(event: WorkflowEvent, t: BuilderT): TriggerMeta {
  const row = CATALOG.triggers.find((entry) => entry.id === event);
  if (!row) return { event, label: event, blurb: "", phrase: event, tone: "apply" };
  const key = `catalog.triggers.${camelCase(event)}`;
  return {
    event,
    tone: row.tone,
    label: t(`${key}.label`),
    blurb: t(`${key}.blurb`),
    phrase: t(`${key}.phrase`),
  };
}

/** Every trigger in picker order, with labels resolved. */
export function triggerCatalog(t: BuilderT): TriggerMeta[] {
  return CATALOG.triggers.map((row) => triggerMeta(row.id, t));
}

// ---------------------------------------------------------------------------
// Condition operators + field kinds
// ---------------------------------------------------------------------------

export type OperatorMeta = {
  op: Operator;
  label: string;
  /** Whether the right-hand value is collected from the user. */
  wantsValue: boolean;
  /** Hint for the value input type. */
  valueKind?: "text" | "number" | "list" | "duration";
};

const OPERATOR_ROWS: Array<Omit<OperatorMeta, "label">> = [
  { op: "eq", wantsValue: true, valueKind: "text" },
  { op: "ne", wantsValue: true, valueKind: "text" },
  { op: "gt", wantsValue: true, valueKind: "number" },
  { op: "gte", wantsValue: true, valueKind: "number" },
  { op: "lt", wantsValue: true, valueKind: "number" },
  { op: "lte", wantsValue: true, valueKind: "number" },
  { op: "in", wantsValue: true, valueKind: "list" },
  { op: "not_in", wantsValue: true, valueKind: "list" },
  { op: "includes", wantsValue: true, valueKind: "text" },
  { op: "starts_with", wantsValue: true, valueKind: "text" },
  { op: "ends_with", wantsValue: true, valueKind: "text" },
  { op: "contains", wantsValue: true, valueKind: "text" },
  { op: "is_set", wantsValue: false },
  { op: "is_empty", wantsValue: false },
  { op: "match_any", wantsValue: true, valueKind: "list" },
  { op: "regex", wantsValue: true, valueKind: "text" },
  { op: "before_now_by", wantsValue: true, valueKind: "duration" },
  { op: "within_last", wantsValue: true, valueKind: "duration" },
];

/**
 * Operators offered on a free-text field. Regex stays in the engine only, and
 * the relative-time operators belong to date fields.
 */
export const RECRUITER_OPERATORS: Operator[] = OPERATOR_ROWS
  .filter((entry) => entry.op !== "regex" && entry.valueKind !== "duration")
  .map((entry) => entry.op);

export function operatorMeta(op: Operator, t: BuilderT): OperatorMeta {
  const row = OPERATOR_ROWS.find((entry) => entry.op === op) ?? OPERATOR_ROWS[0]!;
  return { ...row, label: t(`catalog.operators.${camelCase(row.op)}`) };
}

export type FieldKindMeta = {
  kind: "candidate" | "application" | "job" | "ai" | "trigger" | "literal";
  label: string;
  blurb: string;
  /** Common paths offered as quick picks in the path input. */
  paths: string[];
};

const FIELD_KIND_ROWS: Array<{ kind: FieldKindMeta["kind"]; paths: string[] }> = (
  ["candidate", "application", "job", "ai", "trigger", "literal"] as const
).map((kind) => ({
  kind,
  paths: CATALOG.fields.filter((field) => field.kind === kind && field.quickPick).map((field) => field.path),
}));

export function fieldKindMeta(kind: FieldKindMeta["kind"], t: BuilderT): FieldKindMeta {
  const row = FIELD_KIND_ROWS.find((entry) => entry.kind === kind) ?? FIELD_KIND_ROWS[0]!;
  return {
    kind: row.kind,
    paths: row.paths,
    label: t(`catalog.fieldKinds.${row.kind}.label`),
    blurb: t(`catalog.fieldKinds.${row.kind}.blurb`),
  };
}

/** All field kinds in picker order, with labels resolved. */
export function fieldKindCatalog(t: BuilderT): FieldKindMeta[] {
  return FIELD_KIND_ROWS.map((row) => fieldKindMeta(row.kind, t));
}

// ---------------------------------------------------------------------------
// Actions — display + config-field spec
// ---------------------------------------------------------------------------

/**
 * Describes one config field an action editor renders. `key` matches the key
 * in the action's `config` object validated by the registry's Zod schema. The
 * builder writes plain strings into config; the registry parses/coerces.
 */
export type ConfigField = {
  /** What an unset field means. */
  defaultValue?: string;
  showWhen?: { key: string; value: string };
  literalOnly?: boolean;
  min?: number;
  max?: number;
} & (
  | { key: string; label: string; kind: "text"; placeholder?: string; required?: boolean; maxLength?: number }
  | { key: string; label: string; kind: "datetime"; required?: boolean }
  | { key: string; label: string; kind: "textarea"; placeholder?: string; required?: boolean; maxLength?: number }
  | { key: string; label: string; kind: "select"; options: { value: string; label: string }[]; required?: boolean; placeholder?: string }
  | { key: string; label: string; kind: "stage"; required?: boolean }
  | { key: string; label: string; kind: "toggle"; required?: boolean }
  | { key: string; label: string; kind: "owner"; }
  | { key: string; label: string; kind: "email-template"; placeholder?: string }
  | { key: string; label: string; kind: "document-template"; placeholder?: string; required?: boolean }
  | { key: string; label: string; kind: "document"; required?: boolean; placeholder?: string; maxLength?: number }
  | { key: string; label: string; kind: "document-attachments"; required?: boolean }
  | { key: string; label: string; kind: "document-request"; required?: boolean; placeholder?: string; maxLength?: number }
  | { key: string; label: string; kind: "interview"; required?: boolean; placeholder?: string; maxLength?: number }
  | { key: string; label: string; kind: "due-offset"; placeholder?: string }
  | { key: string; label: string; kind: "tag"; placeholder?: string; required?: boolean; maxLength?: number }
  | { key: string; label: string; kind: "secret-refs"; placeholder?: string }
  | { key: string; label: string; kind: "member-list"; placeholder?: string; required?: boolean }
  | { key: string; label: string; kind: "interview-type"; placeholder?: string; required?: boolean }
  | { key: string; label: string; kind: "number"; placeholder?: string; required?: boolean }
  | { key: string; label: string; kind: "keyval"; placeholder?: string }
  | { key: string; label: string; kind: "document-list"; required?: boolean }
  | { key: string; label: string; kind: "recipient-list" }
);

export type ActionMeta = {
  type: ActionType;
  label: string;
  blurb: string;
  group: "Pipeline" | "Candidate" | "Communication" | "Task" | "Meetings" | "Documents" | "External";
  /** Translated group name for headings. */
  groupLabel: string;
  icon: typeof LightningIcon;
  /** Config fields the editor renders, in order. */
  config: ConfigField[];
  /** Available in the v2 runtime (has a registered handler). False hides from picker. */
  available: boolean;
};

/** Serializable subset of the server tool manifest consumed by the editor. */
export type SafeAutomationToolManifest = {
  type: ActionType;
  version: number;
};

export type PickableActionMeta = ActionMeta & { toolVersion: number };

const ICONS: Record<IconKey, typeof LightningIcon> = {
  calendar: CalendarBlankIcon,
  chat: ChatCircleDotsIcon,
  "check-circle": CheckCircleIcon,
  envelope: EnvelopeSimpleDuotoneIcon,
  gear: GearSixIcon,
  key: KeyDuotoneIcon,
  lightning: LightningIcon,
  "magic-wand": MagicWandDuotoneIcon,
  "paper-plane": PaperPlaneDuotoneIcon,
  pencil: PencilIcon,
  trash: TrashIcon,
  webhooks: WebhooksDuotoneIcon,
};

function resolveConfigField(actionKey: string, row: ConfigFieldSpec, t: BuilderT): ConfigField {
  const fieldKey = `catalog.actions.${actionKey}`;
  const label = t(`${fieldKey}.fields.${row.key}`);
  const placeholder =
    row.placeholder === true
      ? t(`${fieldKey}.placeholders.${row.key}`)
      : row.placeholder;
  const options = row.options?.map((option) => ({
    value: option.value,
    label: option.literal
      ? option.value
      : t(`${fieldKey}.options.${row.key}.${option.value}`),
  }));
  return {
    key: row.key,
    label,
    kind: row.kind,
    required: row.required,
    maxLength: row.maxLength,
    placeholder,
    options,
    defaultValue: row.defaultValue,
    showWhen: row.showWhen,
    literalOnly: row.literalOnly,
    min: row.min,
    max: row.max,
  } as ConfigField;
}

function resolveAction(row: ClientAction, t: BuilderT): ActionMeta {
  const actionKey = `catalog.actions.${camelCase(row.type)}`;
  return {
    type: row.type,
    label: t(`${actionKey}.label`),
    blurb: t(`${actionKey}.blurb`, { secretExample: "{{secrets.NAME}}" }),
    group: row.group,
    groupLabel: t(`catalog.groups.${row.group.toLowerCase()}`),
    icon: ICONS[row.icon],
    available: row.available,
    config: row.config.map((field) => resolveConfigField(camelCase(row.type), field, t)),
  };
}

export function actionMeta(type: ActionType, t: BuilderT): ActionMeta | undefined {
  const row = CATALOG.actions.find((entry) => entry.type === type);
  return row ? resolveAction(row, t) : undefined;
}

/** Actions a user is allowed to pick in the builder (registered + available). */
export function pickableActions(
  manifests: readonly SafeAutomationToolManifest[] | undefined,
  t: BuilderT,
): PickableActionMeta[] {
  const latestVersion = new Map<ActionType, number>();
  for (const manifest of manifests ?? []) {
    const previous = latestVersion.get(manifest.type);
    if (previous === undefined || manifest.version > previous) {
      latestVersion.set(manifest.type, manifest.version);
    }
  }

  return CATALOG.actions
    .filter((action) => action.available)
    .filter((action) => !manifests || latestVersion.has(action.type))
    .map((action) => ({
      ...resolveAction(action, t),
      // Standalone visual tests do not have server data. The live builder
      // always supplies the manifest produced by the versioned registry.
      toolVersion: latestVersion.get(action.type) ?? 1,
    }));
}
