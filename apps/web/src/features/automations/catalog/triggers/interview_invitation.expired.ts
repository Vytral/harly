import { defineTrigger } from "../define";
import { invitationSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "interview_invitation.expired",
  raised: "after-run",
  tone: "interview",
  noSelfTrigger: true,
  provides: ["application", "candidate", "job"],
  sample: invitationSample(() => ({ reason: "expired" })),
});
