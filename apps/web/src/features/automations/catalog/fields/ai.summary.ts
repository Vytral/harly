import { defineField } from "../define";
import { TEXT } from "../support/field-operators";

export default defineField({
  kind: "ai",
  path: "summary",
  quickPick: true,
  type: "text",
  operators: TEXT,
  requires: "application",
  example: { op: "contains", value: "TypeScript" },
});
