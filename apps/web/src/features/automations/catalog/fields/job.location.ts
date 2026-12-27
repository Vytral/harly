import { defineField } from "../define";
import { TEXT } from "../support/field-operators";

export default defineField({
  kind: "job",
  path: "location",
  quickPick: true,
  type: "text",
  operators: TEXT,
  requires: "job",
  example: { op: "contains", value: "Berlin" },
});
