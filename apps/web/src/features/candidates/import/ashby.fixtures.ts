/**
 * Synthetic Ashby payloads in the documented shapes:
 * https://developers.ashbyhq.com/reference/candidateinfo (Candidate, ContactInfo,
 * SocialLink, CandidateTag, CandidateLocation)
 * https://developers.ashbyhq.com/reference/candidatelist
 * https://developers.ashbyhq.com/reference/responses (success:false with HTTP 200)
 * https://developers.ashbyhq.com/docs/pagination-and-incremental-sync
 */
export const fullCandidate = {
  id: "e9ed20fd-d45f-4aad-8a00-a19bfba0083e",
  createdAt: "2024-01-15T10:30:00.000Z",
  updatedAt: "2024-01-16T10:30:00.000Z",
  name: "Adam Hart",
  doNotContact: false,
  primaryEmailAddress: { value: "adam.hart@example.com", type: "Personal", isPrimary: true },
  emailAddresses: [{ value: "adam.hart@example.com", type: "Personal", isPrimary: true }],
  primaryPhoneNumber: { value: "+1 555 0100", type: "Personal", isPrimary: true },
  phoneNumbers: [{ value: "+1 555 0100", type: "Personal", isPrimary: true }],
  socialLinks: [
    { type: "LinkedIn", url: "https://www.linkedin.com/in/adam-hart-example" },
    { type: "GitHub", url: "https://github.com/adam-hart-example" },
    { type: "Twitter", url: "https://twitter.com/adam-hart-example" },
    { type: "Website", url: "https://adam.example.com" },
  ],
  tags: [{ id: "f9e52a51-a075-4116-a7b8-484deba69004", title: "Referral", isArchived: false }],
  position: "Engineer",
  company: "Example Co",
  school: "Example University",
  location: {
    id: "f9e52a51-a075-4116-a7b8-484deba69005",
    locationSummary: "Santiago, Chile",
    locationComponents: [
      { type: "City", name: "Santiago" },
      { type: "Country", name: "Chile" },
    ],
  },
  applicationIds: [],
  fileHandles: [],
  resumeFileHandle: null,
  profileUrl: "https://app.ashbyhq.com/candidates/e9ed20fd-d45f-4aad-8a00-a19bfba0083e",
};

export const candidateList = (results: unknown[]) => ({
  success: true,
  results,
  moreDataAvailable: false,
  syncToken: "sync-token-example",
});

export const candidateInfo = (candidate: unknown) => ({ success: true, results: candidate });

export const errorBody = {
  responses: {
    success: false,
    errorInfo: { code: "application_not_found", message: "Application not found", requestId: "01J" },
  },
  openapi: { success: false, errors: [{ message: "Example error message" }] },
  cursor: {
    success: false,
    errors: ["next_cursor_expired"],
    errorInfo: { code: "next_cursor_expired", message: "The cursor has expired." },
  },
  permission: { success: false, errorInfo: { code: "missing_endpoint_permission", message: "Missing permission" } },
};
