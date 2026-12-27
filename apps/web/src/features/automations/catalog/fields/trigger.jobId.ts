import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "trigger",
  path: "jobId",
  quickPick: true,
  type: "id",
  operators: CHOICE,
  options: "jobs",
  triggers: ["application.owner_changed", "candidate.referred", "task.created", "task.updated"],
  instead: "application.jobId",
  example: { op: "eq", value: "<job id>" },
});
