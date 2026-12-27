import { defineField } from "../define";
import { TEXT } from "../support/field-operators";

export default defineField({
  kind: "candidate",
  path: "location",
  quickPick: true,
  type: "text",
  operators: TEXT,
  requires: "candidate",
  example: { op: "contains", value: "Berlin" },
});
