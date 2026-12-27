import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "job",
  path: "workplaceType",
  quickPick: true,
  type: "choice",
  operators: CHOICE,
  options: "workplaceTypes",
  requires: "job",
  alwaysPresent: true,
  example: { op: "eq", value: "remote" },
});
