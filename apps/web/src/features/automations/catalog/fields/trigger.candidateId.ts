import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "trigger",
  path: "candidateId",
  quickPick: true,
  type: "id",
  operators: CHOICE,
  triggers: ["application.owner_changed", "candidate.referred", "task.created", "task.updated"],
  example: { op: "is_set", value: null },
});
