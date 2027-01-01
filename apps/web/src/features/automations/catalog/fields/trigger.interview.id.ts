import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

/** A nested event value: conditions cannot read it, later steps can bind it. */
export default defineField({
  kind: "trigger",
  path: "interview.id",
  quickPick: true,
  type: "id",
  operators: CHOICE,
  triggers: [],
  bindOnly: true,
  example: { op: "is_set", value: null },
});
