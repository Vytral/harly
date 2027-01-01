import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "application",
  path: "ownerId",
  quickPick: false,
  type: "id",
  operators: CHOICE,
  options: "members",
  requires: "application",
  example: { op: "is_empty", value: null },
});
