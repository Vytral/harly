import { defineField } from "../define";
import { LABELS } from "../support/field-operators";

export default defineField({
  kind: "candidate",
  path: "tagLabels",
  quickPick: false,
  type: "labels",
  operators: LABELS,
  options: "tags",
  requires: "candidate",
  example: { op: "includes", value: "vip" },
});
