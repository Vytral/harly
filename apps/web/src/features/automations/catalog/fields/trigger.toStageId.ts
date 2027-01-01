import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "trigger",
  path: "toStageId",
  quickPick: true,
  type: "id",
  operators: CHOICE,
  options: "stages",
  triggers: ["application.stage_changed"],
  instead: "application.currentStageId",
  example: { op: "eq", value: "<stage id>" },
});
