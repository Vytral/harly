import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "application",
  path: "status",
  quickPick: true,
  type: "choice",
  operators: CHOICE,
  options: "applicationStatuses",
  requires: "application",
  alwaysPresent: true,
  example: { op: "eq", value: "active" },
});
