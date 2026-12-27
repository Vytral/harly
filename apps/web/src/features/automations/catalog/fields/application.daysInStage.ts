import { defineField } from "../define";
import { NUMBER } from "../support/field-operators";

/** Whole days since the last stage move, as in "No movement". */
export default defineField({
  kind: "application",
  path: "daysInStage",
  quickPick: false,
  type: "number",
  operators: NUMBER,
  requires: "application",
  unknownWhenMissing: true,
  alwaysPresent: true,
  example: { op: "gte", value: 5 },
});
