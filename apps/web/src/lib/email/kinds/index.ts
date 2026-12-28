import offerExtended from "./offer.extended";
import offerReminder from "./offer.reminder";
import offerWithdrawn from "./offer.withdrawn";
import offerRequestAnswered from "./offer.request.answered";
import applicationReceivedCandidate from "./application.received.candidate";
import applicationReceivedRecruiter from "./application.received.recruiter";
import pipelineStage from "./pipeline.stage";
import pipelineRejected from "./pipeline.rejected";
import interviewScheduled from "./interview.scheduled";
import interviewRescheduled from "./interview.rescheduled";
import interviewCanceled from "./interview.canceled";
import interviewReminder from "./interview.reminder";
import interviewInvitation from "./interview.invitation";
import interviewInterviewer from "./interview.interviewer";
import interviewLinkReady from "./interview.link.ready";
import interviewTimesNeeded from "./interview.times.needed";
import nativeSignatureInvitation from "./native.signature.invitation";
import nativeSignatureNotice from "./native.signature.notice";
import nativeSignatureOtp from "./native.signature.otp";
import reportScheduled from "./report.scheduled";
import automationEmail from "./automation.email";
import candidateBulk from "./candidate.bulk";
import privacyRequestReceived from "./privacy.request.received";
import applicationRepeatedCandidate from "./application.repeated.candidate";
import candidateEntryLink from "./candidate.entry.link";
import portalEmailChange from "./portal.email.change";
import applicationDraftCandidate from "./application.draft.candidate";
import teamDigest from "./team.digest";
import jobAlertConfirm from "./job.alert.confirm";
import jobAlertDigest from "./job.alert.digest";
import talentConsentConfirmed from "./talent.consent.confirmed";
import talentConsentReminder from "./talent.consent.reminder";
import surveyInvitation from "./survey.invitation";
import type { OutboxKind } from "./define";

/** Every email the outbox can deliver. A new kind is a new file and one line here. */
export const OUTBOX_KINDS: ReadonlyMap<string, OutboxKind> = new Map(
  [
    offerExtended,
    offerReminder,
    offerWithdrawn,
    offerRequestAnswered,
    applicationReceivedCandidate,
    applicationReceivedRecruiter,
    pipelineStage,
    pipelineRejected,
    interviewScheduled,
    interviewRescheduled,
    interviewCanceled,
    interviewReminder,
    interviewInvitation,
    interviewInterviewer,
    interviewLinkReady,
    interviewTimesNeeded,
    nativeSignatureInvitation,
    nativeSignatureNotice,
    nativeSignatureOtp,
    reportScheduled,
    automationEmail,
    candidateBulk,
    privacyRequestReceived,
    applicationRepeatedCandidate,
    candidateEntryLink,
    portalEmailChange,
    applicationDraftCandidate,
    teamDigest,
    jobAlertConfirm,
    jobAlertDigest,
    talentConsentConfirmed,
    talentConsentReminder,
    surveyInvitation,
  ].map((definition) => [definition.kind, definition]),
);
