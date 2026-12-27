import { defineField } from "../define";
import { TEXT } from "../support/field-operators";

export default defineField({
  kind: "candidate",
  path: "firstName",
  quickPick: true,
  type: "text",
  operators: TEXT,
  requires: "candidate",
  alwaysPresent: true,
  example: { op: "contains", value: "Ada" },
});
