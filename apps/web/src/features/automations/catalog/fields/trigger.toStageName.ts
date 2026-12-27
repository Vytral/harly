import { defineField } from "../define";
import { TEXT } from "../support/field-operators";

export default defineField({
  kind: "trigger",
  path: "toStageName",
  quickPick: true,
  type: "text",
  operators: TEXT,
  triggers: ["application.stage_changed"],
  instead: "application.stageKind",
  example: { op: "eq", value: "Phone screen" },
});
