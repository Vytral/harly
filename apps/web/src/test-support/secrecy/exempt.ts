/**
 * Candidate-facing things with no registered surface, each with the reason why
 * a held rejection cannot show through it. A key ending in `/` covers a folder.
 */

export const EXEMPT_ROUTES: Record<string, string> = {
  "(portal)/portal/login/page.tsx": "Signed out: no candidate is known.",
  "(portal)/portal/magic/page.tsx": "Signs in with a link; reads no application.",
  "(portal)/portal/reset/page.tsx": "Password reset; reads no application.",
  "(portal)/portal/access/page.tsx": "Signed out: asks for access, reads no application.",
  "(public)/": "Career site and setup: the same for every visitor. Submitting is covered by the public API surface.",
  "(portal)/portal/email-change/[token]/page.tsx": "Confirms a new address from a link; reads no application.",
  "api/portal/auth/": "Sign-in only: sessions and links, no application data.",
  "api/portal/passkey/": "Sign-in only: passkey ceremony.",
  "api/portal/storage/": "Upload addresses built from the request alone.",
  "api/portal/documents/presign/route.ts": "Upload address built from the request alone.",
  "api/public/v1/image/": "Image upload helpers built from the request alone.",
  "api/public/v1/resume/presign/route.ts": "Upload address built from the request alone.",
  "api/public/job-alerts/": "Unsubscribes an address from job alerts; reads no candidate or application.",
};

export const EXEMPT_ACTIONS: Record<string, string> = {
  "portal/actions#sendPortalMagicLinkAction": "Signed out: the same answer for every address.",
  "portal/actions#sendPortalMagicLinkFormAction": "Signed out: the same answer for every address.",
  "portal/actions#signOutPortalAction": "Ends the session.",
  "portal/auth-actions#": "Sign-in and password: no application data.",
  "portal/passkey-actions#": "Passkey management: no application data.",
  "portal/profile-actions#": "The candidate's own profile, language and erasure request; reads no application status.",
  "portal/self-service-actions#saveAvailabilityAction": "The candidate's own words about availability; reads no application.",
  "portal/self-service-actions#requestEmailChangeAction": "About the account: depends on signatures and addresses, never on an application.",
  "portal/self-service-actions#cancelEmailChangeAction": "Revokes a pending link; reads no application.",
  "portal/self-service-actions#confirmEmailChangeAction": "Proved by the link alone; reads no application.",
  "applications/actions#": "Public form: same submission core as the public API surface, and the same answer for a duplicate.",
};

export const EXEMPT_EMAILS: Record<string, string> = {
  "application.received.recruiter": "Goes to the team.",
  "interview.interviewer": "Goes to the team.",
  "interview.times.needed": "Goes to the team.",
  "report.scheduled": "Goes to the team.",
  "team.digest": "Goes to the team.",
  "offer.extended": "A rejection with a delayed email is refused while an offer is out (`delayWithSentOffer`).",
  "offer.reminder": "Only for sent offers, which a held rejection cannot have.",
  "offer.withdrawn": "Only a recruiter withdrawing a sent offer queues it, and a held rejection has none.",
  "native.signature.invitation": "Sent for a signature request; its content reads no application.",
  "native.signature.notice": "About a signature request; its content reads no application.",
  "native.signature.otp": "A code for the signing page.",
  "automation.email": "Held by the automation worker; covered by the automation surface.",
  "candidate.bulk": "Text a recruiter writes and sends by hand.",
  "application.draft.candidate": "A link to an unsent draft, with the job title; reads no application.",
  "portal.email.change": "About the address of the account; reads no application.",
  "privacy.request.received": "Receipt for the candidate's own request.",
  "job.alert.confirm": "To an address that typed itself into the career page; reads no candidate or application.",
  "talent.consent.confirmed": "About the person's own consent; reads no application.",
  "talent.consent.reminder": "About the person's own consent; reads no application.",
  "job.alert.digest": "Open jobs for a job alert subscriber; reads no candidate or application.",
};
