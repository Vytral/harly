import { defineTrigger } from "../define";
import { invitationSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "interview_invitation.times_needed",
  raised: "by-person",
  tone: "interview",
  noSelfTrigger: true,
  provides: ["application", "candidate", "job"],
  sample: invitationSample(() => ({ reason: "candidate_note" })),
});
