import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "ai",
  path: "recommendation",
  quickPick: true,
  type: "choice",
  operators: CHOICE,
  options: "recommendations",
  requires: "application",
  example: { op: "eq", value: "yes" },
});
