import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "application",
  path: "stageKind",
  quickPick: false,
  type: "choice",
  operators: CHOICE,
  options: "stageKinds",
  requires: "application",
  alwaysPresent: true,
  example: { op: "eq", value: "interview" },
});
