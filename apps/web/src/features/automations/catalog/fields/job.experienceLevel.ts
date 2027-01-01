import { defineField } from "../define";
import { TEXT } from "../support/field-operators";

export default defineField({
  kind: "job",
  path: "experienceLevel",
  quickPick: false,
  type: "text",
  operators: TEXT,
  options: "experienceLevels",
  requires: "job",
  example: { op: "contains", value: "junior" },
});
