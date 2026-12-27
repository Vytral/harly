import offerExtended from "./offer.extended";
import offerReminder from "./offer.reminder";
import offerWithdrawn from "./offer.withdrawn";
import applicationReceivedCandidate from "./application.received.candidate";
import applicationReceivedRecruiter from "./application.received.recruiter";
import pipelineStage from "./pipeline.stage";
import pipelineRejected from "./pipeline.rejected";
import interviewScheduled from "./interview.scheduled";
import interviewRescheduled from "./interview.rescheduled";
import interviewCanceled from "./interview.canceled";
import interviewReminder from "./interview.reminder";
import interviewInterviewer from "./interview.interviewer";
import nativeSignatureInvitation from "./native.signature.invitation";
import nativeSignatureNotice from "./native.signature.notice";
import nativeSignatureOtp from "./native.signature.otp";
import reportScheduled from "./report.scheduled";
import automationEmail from "./automation.email";
import candidateBulk from "./candidate.bulk";
import privacyRequestReceived from "./privacy.request.received";
import applicationAlreadyReceived from "./application.already_received";
import candidateFirstEntryLink from "./candidate.first_entry_link";
import type { OutboxKind } from "./define";

/** Every email the outbox can deliver. A new kind is a new file and one line here. */
export const OUTBOX_KINDS: ReadonlyMap<string, OutboxKind> = new Map(
  [
    offerExtended,
    offerReminder,
    offerWithdrawn,
    applicationReceivedCandidate,
    applicationReceivedRecruiter,
    pipelineStage,
    pipelineRejected,
    interviewScheduled,
    interviewRescheduled,
    interviewCanceled,
    interviewReminder,
    interviewInterviewer,
    nativeSignatureInvitation,
    nativeSignatureNotice,
    nativeSignatureOtp,
    reportScheduled,
    automationEmail,
    candidateBulk,
    privacyRequestReceived,
    applicationAlreadyReceived,
    candidateFirstEntryLink,
  ].map((definition) => [definition.kind, definition]),
);
