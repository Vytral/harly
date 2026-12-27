import { defineField } from "../define";
import { TEXT } from "../support/field-operators";

export default defineField({
  kind: "job",
  path: "title",
  quickPick: true,
  type: "text",
  operators: TEXT,
  requires: "job",
  alwaysPresent: true,
  example: { op: "contains", value: "Engineer" },
});
