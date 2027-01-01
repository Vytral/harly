import { defineField } from "../define";
import { NUMBER } from "../support/field-operators";

/** Empty when the material did not allow a score, or nothing was evaluated: see `ai.scoreStatus`. */
export default defineField({
  kind: "ai",
  path: "score",
  quickPick: true,
  type: "number",
  operators: NUMBER,
  requires: "application",
  example: { op: "gte", value: 75 },
});
