import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "trigger",
  path: "applicationId",
  quickPick: true,
  type: "id",
  operators: CHOICE,
  triggers: ["task.created", "task.updated"],
  example: { op: "is_set", value: null },
});
