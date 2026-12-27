/** The editor's working copy of a criterion, and what it sends to be saved. Pure. */
import type { Criterion } from "../criteria";
import type { AssessedIn, CriterionInputType } from "../rubric-schema";

export type EditorItem = {
  /** Identity on screen; never stored. */
  uid: string;
  /** Kept from a stored criterion. New ones get theirs from the server. */
  key?: string;
  label: string;
  type: CriterionInputType;
  importance: "required" | "preferred";
  weight: number;
  aliasText: string;
  sourceProvenance?: Criterion["sourceProvenance"];
  minimumValue: number | null;
  isKnockout: boolean;
  excluded: boolean;
  description: string;
  isPrivate: boolean;
  assessedIn: AssessedIn;
  anchors: Record<string, string>;
  questionKey: string | null;
};

export const WEIGHT_PRESETS = { low: 25, normal: 50, high: 75 } as const;

let next = 0;
const uid = () => `criterion-${++next}`;

export function blankItem(): EditorItem {
  return {
    uid: uid(),
    label: "",
    type: "skill",
    importance: "preferred",
    weight: WEIGHT_PRESETS.normal,
    aliasText: "",
    minimumValue: null,
    isKnockout: false,
    excluded: false,
    description: "",
    isPrivate: false,
    assessedIn: "both",
    anchors: {},
    questionKey: null,
  };
}

type Stored = Omit<Criterion, "position" | "minimumEducationLevelRank" | "key"> & { key?: string };

export function toItem(criterion: Stored): EditorItem {
  return {
    ...blankItem(),
    key: criterion.key,
    label: criterion.label,
    type: criterion.type,
    importance: criterion.importance,
    weight: criterion.weight,
    aliasText: criterion.aliases.join(", "),
    sourceProvenance: criterion.sourceProvenance,
    minimumValue: criterion.minimumValue,
    isKnockout: criterion.isKnockout,
    excluded: criterion.excluded,
    description: criterion.description ?? "",
    isPrivate: criterion.isPrivate,
    assessedIn: criterion.assessedIn,
    anchors: { ...(criterion.anchors ?? {}) },
    questionKey: criterion.questionKey,
  };
}

export function aliasesOf(text: string): string[] {
  return [...new Set(text.split(",").map((alias) => alias.trim().slice(0, 80)).filter(Boolean))].slice(0, 20);
}

export function toInput(item: EditorItem) {
  const hasMinimum = item.type === "experience_years" || item.type === "education";
  return {
    ...(item.key ? { key: item.key } : {}),
    label: item.label.trim(),
    type: item.type,
    importance: item.importance,
    weight: item.weight,
    aliases: aliasesOf(item.aliasText),
    ...(item.sourceProvenance ? { sourceProvenance: item.sourceProvenance } : {}),
    minimumValue: hasMinimum ? item.minimumValue : null,
    isKnockout: item.isKnockout && item.importance === "required",
    excluded: item.excluded,
    description: item.description.trim() || null,
    isPrivate: item.isPrivate,
    assessedIn: item.assessedIn,
    anchors: Object.fromEntries(Object.entries(item.anchors).filter(([, text]) => text.trim())),
    questionKey: item.questionKey,
  };
}

/** Each criterion's share of the score, in percent. Disqualifiers carry none. */
export function weightShares(items: readonly EditorItem[]): Map<string, number> {
  const total = items.reduce((sum, item) => sum + (item.excluded ? 0 : item.weight), 0);
  return new Map(
    items.map((item) => [item.uid, item.excluded || total === 0 ? 0 : Math.round((item.weight * 100) / total)]),
  );
}
