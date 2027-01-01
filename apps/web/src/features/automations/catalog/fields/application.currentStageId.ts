import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "application",
  path: "currentStageId",
  quickPick: true,
  type: "id",
  operators: CHOICE,
  options: "stages",
  requires: "application",
  alwaysPresent: true,
  example: { op: "eq", value: "<stage id>" },
});
