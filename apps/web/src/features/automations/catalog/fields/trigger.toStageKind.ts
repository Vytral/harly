import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "trigger",
  path: "toStageKind",
  quickPick: false,
  type: "choice",
  operators: CHOICE,
  options: "stageKinds",
  triggers: ["application.stage_changed"],
  instead: "application.stageKind",
  example: { op: "eq", value: "interview" },
});
