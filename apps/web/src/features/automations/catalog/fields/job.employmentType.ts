import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "job",
  path: "employmentType",
  quickPick: true,
  type: "choice",
  operators: CHOICE,
  options: "employmentTypes",
  requires: "job",
  alwaysPresent: true,
  example: { op: "eq", value: "full_time" },
});
