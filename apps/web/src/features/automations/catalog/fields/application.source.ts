import { defineField } from "../define";
import { TEXT } from "../support/field-operators";

export default defineField({
  kind: "application",
  path: "source",
  quickPick: true,
  type: "text",
  operators: TEXT,
  options: "sources",
  requires: "application",
  example: { op: "eq", value: "public_form" },
});
