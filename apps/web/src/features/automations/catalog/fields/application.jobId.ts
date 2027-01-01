import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "application",
  path: "jobId",
  quickPick: true,
  type: "id",
  operators: CHOICE,
  options: "jobs",
  requires: "application",
  alwaysPresent: true,
  example: { op: "eq", value: "<job id>" },
});
