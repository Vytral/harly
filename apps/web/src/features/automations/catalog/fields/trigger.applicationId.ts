import { defineField } from "../define";
import { CHOICE } from "../support/field-operators";

export default defineField({
  kind: "trigger",
  path: "applicationId",
  quickPick: true,
  type: "id",
  operators: CHOICE,
  triggers: [
    "task.created", "task.updated",
    "application.stage_idle", "application.age_reached", "interview.starting_soon", "interview.time_passed", "interview.feedback_overdue", "offer.expiring", "task.overdue", "document_request.overdue",
  ],
  example: { op: "is_set", value: null },
});
