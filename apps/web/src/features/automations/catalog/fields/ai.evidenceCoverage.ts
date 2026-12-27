import { defineField } from "../define";
import { NUMBER } from "../support/field-operators";

/** Share of the criteria weight that had evidence, 0 to 100. Not the score. */
export default defineField({
  kind: "ai",
  path: "evidenceCoverage",
  quickPick: false,
  type: "number",
  operators: NUMBER,
  requires: "application",
  example: { op: "lt", value: 50 },
});
