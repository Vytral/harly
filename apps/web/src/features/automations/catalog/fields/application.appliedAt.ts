import { defineField } from "../define";
import { DATE } from "../support/field-operators";

export default defineField({
  kind: "application",
  path: "appliedAt",
  quickPick: false,
  type: "date",
  operators: DATE,
  requires: "application",
  example: { op: "before_now_by", value: "7d" },
});
