import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

/** `scored`, `insufficient_evidence` or `not_evaluated`, from the latest evaluation. */
export default defineField({
  kind: "ai",
  path: "scoreStatus",
  quickPick: false,
  type: "choice",
  operators: CHOICE,
  options: "scoreStatuses",
  requires: "application",
  alwaysPresent: true,
  example: { op: "eq", value: "insufficient_evidence" },
});
