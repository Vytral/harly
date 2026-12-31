import { defineTrigger } from "../define";
import { invitationSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "interview_invitation.booked",
  raised: "by-person",
  tone: "interview",
  noSelfTrigger: true,
  provides: ["interview", "application", "candidate", "job"],
  sample: invitationSample(() => ({ interviewId: "sample-interview", startsAt: "2030-01-15T10:00:00.000Z" })),
});
